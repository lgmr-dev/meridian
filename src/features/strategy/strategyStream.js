import fetchNDJSON from "../../utils/fetchNDJSON";

export async function collectStrategyResult(url, payload, { signal, onProgress }) {
  let finalResult = null;
  let terminalSeen = false;
  await fetchNDJSON(url, payload, {
    context: "Strategy",
    signal,
    onLine: (msg) => {
      if (!msg || typeof msg !== "object") throw new Error("Invalid Strategy stream frame");
      if (terminalSeen) {
        throw new Error("Strategy stream emitted a frame after its terminal result");
      }
      if (msg.type === "progress") {
        onProgress(msg);
      } else if (msg.type === "done") {
        if (!msg.data || typeof msg.data !== "object" || Array.isArray(msg.data)) {
          throw new Error("Strategy stream terminal result must be a JSON object");
        }
        terminalSeen = true;
        finalResult = msg.data;
      } else if (msg.type === "error") {
        const error = new Error(msg.detail || "Strategy calculation failed");
        error.diagnosticId = msg.diagnostic_id || null;
        error.technicalDetail = msg.technical_detail || null;
        throw error;
      } else {
        throw new Error(`Unexpected Strategy stream frame type: ${String(msg.type)}`);
      }
    },
  });
  if (!terminalSeen || finalResult == null) {
    throw new Error("Strategy stream ended before a complete result was received");
  }
  return finalResult;
}
