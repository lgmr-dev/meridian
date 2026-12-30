import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  delete globalThis.__MERIDIAN_API_URL__;
  vi.resetModules();
});

async function sourceUrl(name) {
  const { taxSourceUrl } = await import("../tax/useTaxTerritory");
  return taxSourceUrl(name);
}

describe("Tax source document URL", () => {
  it("gives a same-origin URL in the browser mode", async () => {
    expect(await sourceUrl("U0000001.2025.PWC_DE.pdf")).toBe(
      `${globalThis.location.origin}/api/territories/DE/tax/sources/U0000001.2025.PWC_DE.pdf/content`
    );
  });

  it("gives no URL when the API has another origin, as in the packaged app", async () => {
    globalThis.__MERIDIAN_API_URL__ = "http://127.0.0.1:18321";

    expect(await sourceUrl("U0000001.2025.PWC_DE.pdf")).toBeNull();
  });
});
