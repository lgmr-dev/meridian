import { API } from "../constants";

const answers = new Map();
const requests = new Map();

async function requestTickerValidation(ticker, dataSource) {
  const params = new URLSearchParams({ ticker, data_source: dataSource });
  const res = await fetch(`${API}/api/validate-ticker?${params.toString()}`);
  if (!res.ok) throw new Error(`Ticker validation failed with HTTP ${res.status}`);
  const data = await res.json();
  if (typeof data?.valid !== "boolean" || data.error != null) {
    throw new Error("Ticker validation returned no definitive answer");
  }
  return { valid: data.valid, name: data.name ?? null };
}

export function fetchTickerValidation(ticker, dataSource) {
  const normalized = String(ticker).trim().toUpperCase();
  const key = `${dataSource}:${normalized}`;
  if (answers.has(key)) return Promise.resolve(answers.get(key));
  if (!requests.has(key)) {
    const request = requestTickerValidation(normalized, dataSource)
      .then((answer) => {
        if (answer.valid) answers.set(key, answer);
        return answer;
      })
      .finally(() => requests.delete(key));
    requests.set(key, request);
  }
  return requests.get(key);
}

export function clearTickerValidationCache() {
  answers.clear();
  requests.clear();
}
