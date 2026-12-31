export const PALETTES = {
  "meridian-pro": {
    bg: "#111315",
    panel: "#181b1f",
    border: "rgba(238,233,223,0.11)",
    accent: "#d7b3a4",
    accent2: "#d1a65a",
    accent3: "#80aeb1",
    muted: "#8b939a",
    text: "#eee9df",
    textDim: "#aaa39a",
    success: "#82b58d",
    danger: "#d9827f",
    p50: "#d7b3a4",
    inputBg: "#0b0d0f",
    pine: "#6ba6af",
    iris: "#b9a5ca",
  },
  "rose-pine": {
    bg: "#191724",
    panel: "#1f1d2e",
    border: "#26233a",
    accent: "#ebbcba",
    accent2: "#f6c177",
    accent3: "#9ccfd8",
    muted: "#9993ac",
    text: "#e0def4",
    textDim: "#aaa4c2",
    success: "#9ccfd8",
    danger: "#eb6f92",
    p50: "#ebbcba",
    inputBg: "#13111e",
    pine: "#6aa6ba",
    iris: "#c4a7e7",
  },
  moon: {
    bg: "#232136",
    panel: "#2a273f",
    border: "#393552",
    accent: "#ea9a97",
    accent2: "#f6c177",
    accent3: "#9ccfd8",
    muted: "#aaa4bc",
    text: "#e0def4",
    textDim: "#b0aac6",
    success: "#9ccfd8",
    danger: "#ee82a0",
    p50: "#ea9a97",
    inputBg: "#1a1826",
    pine: "#70b4cf",
    iris: "#c4a7e7",
  },
  dawn: {
    bg: "#faf4ed",
    panel: "#fffaf3",
    border: "#f2e9e1",
    accent: "#8f4846",
    accent2: "#86520b",
    accent3: "#2e676f",
    muted: "#625d6d",
    text: "#575279",
    textDim: "#605c77",
    success: "#2e676f",
    danger: "#91475f",
    p50: "#8f4846",
    inputBg: "#f4ede8",
    pine: "#276680",
    iris: "#6e558a",
  },
};

function deriveBands(palette) {
  const pineHex = palette.pine.startsWith("#") ? palette.pine : "#5e6ad2";
  return {
    ...palette,
    p25_75: pineHex + "55",
    p10_90: pineHex + "33",
    p5_95: pineHex + "1a",
  };
}

export const C = deriveBands({ ...PALETTES["rose-pine"] });

export const SCROLLBAR_SIZE = 5;

let _rerender = null;

export function registerRerender(fn) {
  _rerender = fn;
}

export function applyTheme(name) {
  const palette = PALETTES[name];
  if (!palette) return;
  Object.assign(C, deriveBands(palette));
  if (_rerender) _rerender();
}

export function normalizeTheme(name) {
  if (name === "linear") return "rose-pine";
  if (name === "linear-light") return "dawn";
  if (typeof name === "string" && PALETTES[name]) return name;
  return "rose-pine";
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

try {
  const raw = getBrowserLocalStorage()?.getItem("meridian:theme");
  if (raw) {
    const parsed = JSON.parse(raw);
    const migrated = typeof parsed === "string" ? normalizeTheme(parsed) : parsed;
    if (typeof migrated === "string" && PALETTES[migrated]) {
      Object.assign(C, deriveBands(PALETTES[migrated]));
    }
  }
} catch {}

export const sans = {
  fontFamily: "'Inter Variable', sans-serif",
  fontFeatureSettings: "'cv01', 'ss03'",
};

export const mono = {
  fontFamily: "'Inter Variable', sans-serif",
  fontFeatureSettings: "'cv01', 'ss03'",
  fontVariantNumeric: "tabular-nums",
};

export const W = { read: 400, ui: 510, strong: 590 };

export function hexToRgb(hex) {
  if (!hex || !hex.startsWith("#")) return [0, 0, 0];
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function rgbToHsl(input) {
  const [r0, g0, b0] = Array.isArray(input) ? input : hexToRgb(input);
  const r = r0 / 255;
  const g = g0 / 255;
  const b = b0 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  const d = max - min;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
    }
    h *= 60;
  }
  return [h, s * 100, l * 100];
}

function hslToRgb(h, s, l) {
  const sN = clamp(s, 0, 100) / 100;
  const lN = clamp(l, 0, 100) / 100;
  const hN = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * lN - 1)) * sN;
  const x = c * (1 - Math.abs(((hN / 60) % 2) - 1));
  const m = lN - c / 2;
  let rgb;
  if (hN < 60) rgb = [c, x, 0];
  else if (hN < 120) rgb = [x, c, 0];
  else if (hN < 180) rgb = [0, c, x];
  else if (hN < 240) rgb = [0, x, c];
  else if (hN < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const [r, g, b] = rgb;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function rgbToHex([r, g, b]) {
  const h = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function hslToHex(h, s, l) {
  return rgbToHex(hslToRgb(h, s, l));
}

function rgbToLab([r, g, b]) {
  const lin = (c) => {
    const x = c / 255;
    return x > 0.04045 ? Math.pow((x + 0.055) / 1.055, 2.4) : x / 12.92;
  };
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  let X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  let Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  let Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  X = f(X);
  Y = f(Y);
  Z = f(Z);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}

function deltaE76(labA, labB) {
  const dl = labA[0] - labB[0];
  const da = labA[1] - labB[1];
  const db = labA[2] - labB[2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

const CATEGORICAL_THEME_BY_BG = {
  "#191724": "rose-pine",
  "#232136": "moon",
  "#faf4ed": "dawn",
  "#111315": "meridian-pro",
};

function isHexColor(hex) {
  return typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex);
}

function uniqueHexes(colors) {
  const out = [];
  for (const color of colors || []) {
    if (!isHexColor(color)) continue;
    const hex = color.toLowerCase();
    if (!out.includes(hex)) out.push(hex);
  }
  return out;
}

function tone(hex, { s, l, sScale = 1, lDelta = 0 }) {
  const [h, s0, l0] = rgbToHsl(hex);
  return hslToHex(h, clamp(s ?? s0 * sScale, 8, 92), clamp(l ?? l0 + lDelta, 20, 88)).toLowerCase();
}

function curatedCategoricalBase() {
  const key = CATEGORICAL_THEME_BY_BG[(C.bg || "").toLowerCase()] || "custom";
  switch (key) {
    case "rose-pine":
      return [
        C.accent2,
        C.pine,
        tone(C.danger, { l: 58, s: 64 }),
        C.iris,
        C.accent3,
        tone(C.accent, { l: 86, s: 61 }),
        tone(C.accent2, { l: 43, s: 50 }),
        tone(C.iris, { l: 50, s: 22 }),
      ];
    case "moon":
      return [
        C.accent2,
        C.pine,
        tone(C.danger, { l: 58, s: 64 }),
        C.iris,
        C.accent3,
        tone(C.accent, { l: 83, s: 64 }),
        tone(C.accent2, { l: 43, s: 50 }),
        tone(C.iris, { l: 50, s: 22 }),
      ];
    case "dawn":
      return [
        C.accent2,
        C.pine,
        tone(C.danger, { l: 43, s: 35 }),
        C.iris,
        tone(C.success, { l: 55, s: 34 }),
        C.accent,
        tone(C.accent2, { l: 36, s: 55 }),
        tone(C.iris, { l: 36, s: 24 }),
      ];
    case "meridian-pro":
      return [
        C.accent,
        C.pine,
        C.danger,
        C.iris,
        C.success,
        tone(C.accent2, { l: 34, s: 47 }),
        tone(C.accent3, { l: 72, s: 24 }),
        tone(C.iris, { l: 44, s: 8 }),
      ];
    default:
      return [C.accent2, C.pine, C.danger, C.iris, C.success, C.accent3, C.accent, C.muted];
  }
}

function extendCategoricalPalette(base, count) {
  const chosen = uniqueHexes(base);
  const lightBg = rgbToHsl(C.bg)[2] > 50;
  const shifts = lightBg ? [-16, 12, -28, 24] : [16, -14, 28, -24];
  const scales = [0.55, 0.7, 0.85];
  const bgLab = rgbToLab(hexToRgb(C.bg));

  while (chosen.length < count) {
    let best = null;
    let bestD = -1;
    for (const src of chosen.slice(0, 8)) {
      const [h, s, l] = rgbToHsl(src);
      for (const ld of shifts) {
        for (const ss of scales) {
          const cand = hslToHex(
            h,
            clamp(s * ss, 8, 92),
            clamp(l + ld, 20, lightBg ? 78 : 88)
          ).toLowerCase();
          if (chosen.includes(cand)) continue;
          const candLab = rgbToLab(hexToRgb(cand));
          if (deltaE76(candLab, bgLab) < 32) continue;
          const d = Math.min(...chosen.map((c) => deltaE76(candLab, rgbToLab(hexToRgb(c)))));
          if (d > bestD) {
            bestD = d;
            best = cand;
          }
        }
      }
    }
    if (!best) break;
    chosen.push(best);
  }
  return chosen.slice(0, count);
}

export function categoricalColors(n, opts = {}) {
  const count = Math.floor(Number(n) || 0);
  if (count <= 0) return [];
  const override = Array.isArray(opts.sources) ? opts.sources : null;
  const base = uniqueHexes(override || curatedCategoricalBase());
  return extendCategoricalPalette(base.length ? base : [C.accent], count);
}

export const THEME_LIST = [
  { key: "rose-pine", label: "Rosé Pine", preview: "#191724" },
  { key: "moon", label: "Moon", preview: "#232136" },
  { key: "dawn", label: "Dawn", preview: "#faf4ed" },
  { key: "meridian-pro", label: "Meridian Pro", preview: "#111315" },
];

import { CURRENCY, CURRENCIES, getActiveLocale } from "./i18n";
import { formatFixed } from "./utils/localeNumber";

const compactPartsByLocale = new Map();

function compactParts(locale) {
  if (!compactPartsByLocale.has(locale)) {
    const suffix = (value) =>
      new Intl.NumberFormat(locale, { notation: "compact" })
        .formatToParts(value)
        .filter((part) => part.type === "literal" || part.type === "compact")
        .map((part) => part.value)
        .join("");
    const currencyParts = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
    }).formatToParts(1);
    const currencyIndex = currencyParts.findIndex((part) => part.type === "currency");
    const gap =
      currencyParts[currencyIndex + 1]?.type === "literal"
        ? currencyParts[currencyIndex + 1].value
        : "";
    compactPartsByLocale.set(locale, { gap, thousand: suffix(1e3), million: suffix(1e6) });
  }
  return compactPartsByLocale.get(locale);
}

function formatCompactAmount(v, symbol) {
  if (v == null || isNaN(v)) return "\u2014";
  const locale = getActiveLocale();
  const { gap, thousand, million } = compactParts(locale);
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1e6) return `${sign}${symbol}${gap}${formatFixed(abs / 1e6, 2, locale)}${million}`;
  if (abs >= 1e3) return `${sign}${symbol}${gap}${formatFixed(abs / 1e3, 1, locale)}${thousand}`;
  return `${sign}${symbol}${gap}${formatFixed(abs, 0, locale)}`;
}

export const fmt = (v) => formatCompactAmount(v, CURRENCY.symbol);

export const fmtCcy = (v, code) =>
  formatCompactAmount(v, CURRENCIES.find((c) => c.code === code)?.symbol || "$");

export const pct = (v) => (v == null ? "\u2014" : `${formatFixed(v * 100, 1)}%`);
