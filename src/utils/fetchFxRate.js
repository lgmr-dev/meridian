import { API } from "../constants";
import { isValidBudgetDate } from "./isoDate";

export async function fetchFxRate(base, target = "BRL", options = {}) {
  const { date, ...fetchInit } = options || {};
  try {
    if (date && !isValidBudgetDate(date)) return null;
    const params = new URLSearchParams({ base, target });
    if (date) params.set("date", date);
    const res = await fetch(`${API}/api/fx-rate?${params.toString()}`, fetchInit);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.valid) return null;
    if (typeof data.rate !== "number" || !Number.isFinite(data.rate) || data.rate <= 0) {
      return null;
    }
    if (data.date !== undefined && data.date !== null && !isValidBudgetDate(data.date)) {
      return null;
    }
    if (date && (!data.date || data.date > date)) return null;
    return { rate: data.rate, date: data.date };
  } catch {
    return null;
  }
}

export async function validateCurrency(code, options = {}) {
  const normalized = String(code || "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) return "invalid";
  try {
    const res = await fetch(
      `${API}/api/validate-currency?code=${encodeURIComponent(normalized)}`,
      options
    );
    if (!res.ok) return "unavailable";
    const data = await res.json();
    if (data?.valid === true) return "valid";
    return data?.error_code === "unsupported_currency" ? "invalid" : "unavailable";
  } catch {
    return "unavailable";
  }
}
