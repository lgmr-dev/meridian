import { afterEach, describe, expect, it, vi } from "vitest";
import fetchNDJSON from "../utils/fetchNDJSON";
import { collectStrategyResult } from "../features/strategy/strategyStream";
import {
  strategyRequestKey,
  strategyResultMatchesRequest,
  withStrategyProvenance,
} from "../features/strategy/resultProvenance";

function mockStream(...chunks) {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    body: new globalThis.ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(
            typeof chunk === "string" ? new globalThis.TextEncoder().encode(chunk) : chunk
          );
        }
        controller.close();
      },
    }),
  });
}

function mockReader(reader) {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    body: { getReader: () => reader },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("strict Strategy NDJSON handling", () => {
  it("rejects non-finite request numbers before JSON can rewrite them to null", async () => {
    globalThis.fetch = vi.fn();

    await expect(
      fetchNDJSON("/api/test", { start_year: Number.NaN }, { onLine: vi.fn() })
    ).rejects.toThrow("Non-finite numeric value in request payload at $.start_year");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("propagates callback failures instead of treating them as malformed JSON", async () => {
    mockStream('{"type":"error","detail":"calculation failed"}\n');
    await expect(
      fetchNDJSON(
        "/api/test",
        {},
        {
          onLine: (msg) => {
            throw new Error(msg.detail);
          },
        }
      )
    ).rejects.toThrow("calculation failed");
  });

  it("rejects malformed middle and final frames", async () => {
    mockStream('{"type":"progress"}\nnot-json\n');
    await expect(fetchNDJSON("/api/test", {}, { onLine: vi.fn() })).rejects.toThrow(
      "Malformed NDJSON frame"
    );

    mockStream('{"type":"done"');
    await expect(fetchNDJSON("/api/test", {}, { onLine: vi.fn() })).rejects.toThrow(
      "Malformed final NDJSON frame"
    );
  });

  it("flushes split UTF-8 code points and rejects a truncated final code point", async () => {
    const encoder = new globalThis.TextEncoder();
    const valid = encoder.encode('{"type":"done","data":{"label":"ação"}}\n');
    const splitAt = valid.findIndex((byte) => byte === 0xc3) + 1;
    const onLine = vi.fn();
    mockStream(valid.slice(0, splitAt), valid.slice(splitAt));

    await expect(fetchNDJSON("/api/test", {}, { onLine })).resolves.toBeUndefined();
    expect(onLine).toHaveBeenCalledWith({ type: "done", data: { label: "ação" } });

    const prefix = encoder.encode('{"type":"done","data":{"label":"');
    const truncated = new Uint8Array(prefix.length + 1);
    truncated.set(prefix);
    truncated[prefix.length] = 0xc3;
    mockStream(truncated);
    await expect(fetchNDJSON("/api/test", {}, { onLine: vi.fn() })).rejects.toThrow(
      "Malformed final NDJSON frame: invalid UTF-8"
    );
  });

  it("cancels and releases the reader while preserving the canonical failure", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new globalThis.TextEncoder().encode("not-json\n"),
        })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn().mockRejectedValue(new Error("cleanup failed")),
      releaseLock: vi.fn(),
    };
    mockReader(reader);

    await expect(fetchNDJSON("/api/test", {}, { onLine: vi.fn() })).rejects.toThrow(
      "Malformed NDJSON frame"
    );
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("rejects valid-JSON numeric overflow before any callback observes it", async () => {
    const onLine = vi.fn();
    mockStream('{"type":"progress","current":1e400,"total":2}\n');
    await expect(fetchNDJSON("/api/test", {}, { onLine })).rejects.toThrow(
      "Non-finite numeric value in Strategy stream frame at $.current"
    );
    expect(onLine).not.toHaveBeenCalled();

    mockStream('{"type":"done","data":{"nested":[1,-1e400]}}\n');
    await expect(collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })).rejects.toThrow(
      "Non-finite numeric value in Strategy stream frame at $.data.nested[1]"
    );
  });

  it("accepts finite IEEE-754 boundary values", async () => {
    mockStream(
      '{"type":"done","data":{"positive":1.7976931348623157e308,"negative":-1.7976931348623157e308}}\n'
    );
    await expect(collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })).resolves.toEqual({
      positive: Number.MAX_VALUE,
      negative: -Number.MAX_VALUE,
    });
  });

  it("requires one complete terminal result", async () => {
    mockStream('{"type":"progress","current":1,"total":2}\n');
    await expect(collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })).rejects.toThrow(
      "ended before a complete result"
    );

    mockStream('{"type":"done","data":{"answer":42}}\n');
    await expect(collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })).resolves.toEqual({
      answer: 42,
    });
  });

  it.each(["null", "[]", "42"])(
    "rejects a non-object terminal result: %s",
    async (terminalData) => {
      mockStream(`{"type":"done","data":${terminalData}}\n`);
      await expect(collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })).rejects.toThrow(
        "terminal result must be a JSON object"
      );
    }
  );

  it.each([
    '{"type":"progress","current":2,"total":2}',
    '{"type":"error","detail":"late failure"}',
    '{"type":"done","data":{"answer":43}}',
  ])("rejects every frame after the terminal result: %s", async (lateFrame) => {
    mockStream(`{"type":"done","data":{"answer":42}}\n${lateFrame}\n`);
    await expect(collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })).rejects.toThrow(
      "frame after its terminal result"
    );
  });

  it("preserves safe technical diagnostics from development error frames", async () => {
    mockStream(
      '{"type":"error","detail":"Backtest failed unexpectedly (diagnostic abc123).","diagnostic_id":"abc123","technical_detail":"RuntimeError: provider rows were inconsistent"}\n'
    );

    await expect(
      collectStrategyResult("/api/test", {}, { onProgress: vi.fn() })
    ).rejects.toMatchObject({
      message: "Backtest failed unexpectedly (diagnostic abc123).",
      diagnosticId: "abc123",
      technicalDetail: "RuntimeError: provider rows were inconsistent",
    });
  });
});

describe("Strategy result provenance", () => {
  it("treats each hybrid transaction-cost assumption as result-defining", () => {
    const base = {
      weights: [{ ticker: "SPY", weight: 1 }],
      rebalance_spread_pct: 0.001,
      transaction_cost_fixed: 0,
    };
    expect(strategyRequestKey({ ...base, rebalance_spread_pct: 0.002 })).not.toBe(
      strategyRequestKey(base)
    );
    expect(strategyRequestKey({ ...base, transaction_cost_fixed: 25 })).not.toBe(
      strategyRequestKey(base)
    );
  });

  const payload = {
    denomination: "EUR",
    weights: [
      { weight: 0.6, ticker: "SPY" },
      { ticker: "TLT", weight: 0.4 },
    ],
    cashflow: { monthly_amount: 100, mode: "contribute" },
  };

  it("is stable across object key insertion order", () => {
    const reordered = {
      cashflow: { mode: "contribute", monthly_amount: 100 },
      weights: [
        { ticker: "SPY", weight: 0.6 },
        { weight: 0.4, ticker: "TLT" },
      ],
      denomination: "EUR",
    };
    expect(strategyRequestKey(reordered)).toBe(strategyRequestKey(payload));
  });

  it("fails closed for legacy or changed inputs and preserves the submitted snapshot", () => {
    expect(strategyResultMatchesRequest({ value: 1 }, payload)).toBe(false);
    const result = withStrategyProvenance({ value: 1 }, payload);
    expect(strategyResultMatchesRequest(result, payload)).toBe(true);
    expect(strategyResultMatchesRequest(result, { ...payload, denomination: "USD" })).toBe(false);
    expect(
      strategyResultMatchesRequest(
        { ...result, _client_source_manifest_sha256: "0".repeat(64) },
        payload
      )
    ).toBe(false);
    expect(
      strategyResultMatchesRequest(
        { ...result, _client_source_manifest_sha256: undefined },
        payload
      )
    ).toBe(false);
    expect(result._request_payload).toEqual(JSON.parse(strategyRequestKey(payload)));
  });

  it("never matches or records provenance for a non-finite request", () => {
    const validResult = withStrategyProvenance({ value: 1 }, { start_year: null });
    const invalidPayload = { start_year: Number.NaN };

    expect(strategyResultMatchesRequest(validResult, invalidPayload)).toBe(false);
    expect(() => strategyRequestKey(invalidPayload)).toThrow(
      "Non-finite numeric value in Strategy request payload at $.start_year"
    );
    expect(() => withStrategyProvenance({ value: 1 }, invalidPayload)).toThrow(
      "Non-finite numeric value in Strategy request payload at $.start_year"
    );
  });
});
