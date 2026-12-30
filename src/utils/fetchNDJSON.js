import assertFiniteNumbers from "./assertFiniteNumbers";

export class NDJSONProtocolError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "NDJSONProtocolError";
    this.code = code;
  }
}

function parseFrame(text, final = false, context = "Strategy") {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const label = final ? "Malformed final NDJSON frame" : "Malformed NDJSON frame";
    throw new NDJSONProtocolError(
      final ? "malformed_final_frame" : "malformed_frame",
      `${label}: ${error.message}`,
      { cause: error }
    );
  }
  try {
    assertFiniteNumbers(parsed, `${context} stream frame`);
  } catch (error) {
    throw new NDJSONProtocolError("non_finite_frame", error.message, { cause: error });
  }
  return parsed;
}

function decodeStreamChunk(decoder, value, final = false) {
  try {
    return final ? decoder.decode() : decoder.decode(value, { stream: true });
  } catch (error) {
    const label = final ? "Malformed final NDJSON frame" : "Malformed NDJSON stream";
    throw new NDJSONProtocolError(
      final ? "invalid_final_utf8" : "invalid_utf8",
      `${label}: invalid UTF-8`,
      { cause: error }
    );
  }
}

export default async function fetchNDJSON(
  url,
  body,
  { onLine, signal, context = "Strategy" } = {}
) {
  assertFiniteNumbers(body, "request payload");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    let detail;
    try {
      const err = await res.json();
      detail = err.detail || `HTTP ${res.status}`;
    } catch {
      detail = `HTTP ${res.status}`;
    }
    throw new Error(detail);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let failure = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decodeStreamChunk(decoder, value);
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = parseFrame(line, false, context);
        if (onLine) await onLine(parsed);
      }
    }

    buffer += decodeStreamChunk(decoder, undefined, true);
    const finalLines = buffer.split("\n");
    const finalFrame = finalLines.pop();
    for (const line of finalLines) {
      if (!line.trim()) continue;
      const parsed = parseFrame(line, false, context);
      if (onLine) await onLine(parsed);
    }
    if (finalFrame.trim()) {
      const parsed = parseFrame(finalFrame, true, context);
      if (onLine) await onLine(parsed);
    }
  } catch (error) {
    failure = error;
    try {
      await reader.cancel(error);
    } catch {}
  }

  try {
    reader.releaseLock();
  } catch (error) {
    if (!failure) failure = error;
  }

  if (failure) throw failure;
}
