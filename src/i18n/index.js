import { EN } from "./en";
import { PT_BR } from "./pt-BR";

function deepAssign(target, source) {
  for (const key of Object.keys(source)) {
    if (source[key] && typeof source[key] === "object" && !Array.isArray(source[key])) {
      if (!target[key] || typeof target[key] !== "object") target[key] = {};
      deepAssign(target[key], source[key]);
    } else {
      target[key] = source[key];
    }
  }
}

export const T = {};
deepAssign(T, EN);
let translationRevision = 0;
let activeLanguage = "en";

export function getTranslationRevision() {
  return translationRevision;
}

export function getActiveLocale() {
  return activeLanguage === "pt-BR" ? "pt-BR" : "en-US";
}

export const CURRENCIES = [
  { code: "USD", symbol: "$", label: "$ USD" },
  { code: "BRL", symbol: "R$", label: "R$ BRL" },
  { code: "EUR", symbol: "\u20AC", label: "\u20AC EUR" },
];

export const CURRENCY = { code: "USD", symbol: "$" };

const LANG_MAP = { en: EN, "pt-BR": PT_BR };

export const LANG_LIST = [
  { code: "en", label: "EN" },
  { code: "pt-BR", label: "PT" },
];

let _rerender = null;

export function registerI18nRerender(fn) {
  _rerender = fn;
}

export function applyLang(code) {
  const strings = LANG_MAP[code];
  if (!strings) return;
  deepAssign(T, strings);
  activeLanguage = code;
  translationRevision += 1;
  if (typeof document !== "undefined") document.documentElement.lang = code;
  if (_rerender) _rerender();
}

export function applyCurrency(code) {
  const c = CURRENCIES.find((x) => x.code === code);
  if (!c) return;
  Object.assign(CURRENCY, c);
  if (_rerender) _rerender();
}

function getBrowserLocalStorage() {
  const browserWindow =
    typeof document !== "undefined" && document.defaultView
      ? document.defaultView
      : typeof window !== "undefined"
        ? window
        : null;
  if (!browserWindow) return null;
  try {
    return browserWindow.localStorage;
  } catch {
    return null;
  }
}

export function detectLang() {
  try {
    const saved = getBrowserLocalStorage()?.getItem("meridian:lang");
    if (saved && LANG_MAP[saved]) return saved;
  } catch {}
  const nav = navigator.language || "";
  if (nav.startsWith("pt")) return "pt-BR";
  return "en";
}

export function detectCurrency() {
  try {
    const saved = getBrowserLocalStorage()?.getItem("meridian:currency");
    if (saved && CURRENCIES.some((c) => c.code === saved)) return saved;
  } catch {}
  return "USD";
}

try {
  const langRaw = getBrowserLocalStorage()?.getItem("meridian:lang");
  if (langRaw && LANG_MAP[langRaw]) {
    deepAssign(T, LANG_MAP[langRaw]);
    activeLanguage = langRaw;
  }
} catch {}

try {
  const curRaw = getBrowserLocalStorage()?.getItem("meridian:currency");
  if (curRaw) {
    const c = CURRENCIES.find((x) => x.code === curRaw);
    if (c) Object.assign(CURRENCY, c);
  }
} catch {}
