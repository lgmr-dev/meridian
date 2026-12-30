import { describe, it, expect } from "vitest";
import {
  C,
  PALETTES,
  hexToRgb,
  applyTheme,
  normalizeTheme,
  THEME_LIST,
  categoricalColors,
  rgbToHsl,
} from "../theme";

const parseColor = (color) => {
  const rgba = color.match(/^rgba?\(([^)]+)\)$/);
  if (rgba) {
    const [r, g, b, alpha = 1] = rgba[1].split(",").map(Number);
    return [r, g, b, alpha];
  }
  const alpha = color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1;
  return [...hexToRgb(color.slice(0, 7)), alpha];
};

const flatten = (layers) =>
  layers.reduceRight(
    (below, layer) => {
      const [r, g, b, alpha] = parseColor(layer);
      return [r, g, b].map((channel, i) => channel * alpha + below[i] * (1 - alpha));
    },
    [0, 0, 0]
  );

const relativeLuminance = (rgb) => {
  const channels = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
};

const contrastRatio = (foreground, ...backgroundLayers) => {
  const text = relativeLuminance(flatten([foreground, ...backgroundLayers]));
  const surface = relativeLuminance(flatten(backgroundLayers));
  return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
};

const foregroundTokens = [
  "text",
  "textDim",
  "muted",
  "accent",
  "accent2",
  "accent3",
  "success",
  "danger",
  "pine",
  "iris",
];

const surfaces = ["bg", "panel", "inputBg"];

describe("hexToRgb", () => {
  it("parses a color correctly", () => {
    expect(hexToRgb("#eb6f92")).toEqual([235, 111, 146]);
  });
});

describe("normalizeTheme", () => {
  it("migrates retired linear -> rose-pine", () => {
    expect(normalizeTheme("linear")).toBe("rose-pine");
  });

  it("migrates retired linear-light -> dawn", () => {
    expect(normalizeTheme("linear-light")).toBe("dawn");
  });

  it("passes through a valid theme name", () => {
    expect(normalizeTheme("rose-pine")).toBe("rose-pine");
    expect(normalizeTheme("moon")).toBe("moon");
    expect(normalizeTheme("dawn")).toBe("dawn");
    expect(normalizeTheme("meridian-pro")).toBe("meridian-pro");
  });

  it("falls back to rose-pine for an unknown theme name", () => {
    expect(normalizeTheme("nonexistent-theme")).toBe("rose-pine");
    expect(normalizeTheme(undefined)).toBe("rose-pine");
  });
});

describe("theme text contrast", () => {
  it("keeps every normal-text token AA-readable on each surface", () => {
    for (const [themeName, palette] of Object.entries(PALETTES)) {
      for (const surface of surfaces) {
        for (const token of foregroundTokens) {
          expect(
            contrastRatio(palette[token], palette[surface]),
            `${themeName}.${token} on ${surface}`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("keeps every normal-text token AA-readable on its own selected tint", () => {
    for (const [themeName, palette] of Object.entries(PALETTES)) {
      for (const surface of surfaces) {
        for (const token of foregroundTokens) {
          expect(
            contrastRatio(palette[token], palette[token] + "22", palette[surface]),
            `${themeName}.${token} on ${token}22 over ${surface}`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("keeps the shared tinted controls AA-readable", () => {
    for (const [themeName, palette] of Object.entries(PALETTES)) {
      const pairs = {
        "selected view switch": [
          palette.accent,
          palette.accent + "22",
          palette.textDim + "11",
          palette.bg,
        ],
        "idle view switch": [palette.textDim, palette.textDim + "11", palette.bg],
        "InfoTip glyph on bg": [palette.textDim, palette.border, palette.bg],
        "InfoTip glyph on panel": [palette.textDim, palette.border, palette.panel],
        "weight bar label on bg": [palette.text, palette.accent + "33", palette.bg],
        "weight bar label on panel": [palette.text, palette.accent + "33", palette.panel],
        "asset class chip action": [palette.textDim, palette.accent3 + "22", palette.panel],
        "asset class remove confirmation action": [
          palette.textDim,
          palette.danger + "22",
          palette.panel,
        ],
        "asset class merge confirmation": [palette.accent3, palette.accent2 + "22", palette.panel],
        "asset class merge cancel": [palette.textDim, palette.accent2 + "22", palette.panel],
      };
      for (const [name, layers] of Object.entries(pairs)) {
        expect(contrastRatio(...layers), `${themeName} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("categoricalColors", () => {
  it("returns on-theme, distinct colors for every theme", () => {
    const hueGap = (a, b) => {
      const d = Math.abs(a - b) % 360;
      return d > 180 ? 360 - d : d;
    };
    for (const { key } of THEME_LIST) {
      applyTheme(key);
      const familyHues = [C.accent, C.accent2, C.accent3, C.pine, C.iris, C.danger, C.success]
        .filter(Boolean)
        .map((hex) => rgbToHsl(hex)[0]);
      for (const c of categoricalColors(8)) {
        const [h, s] = rgbToHsl(c);
        if (s < 18) continue;
        const nearest = Math.min(...familyHues.map((fh) => hueGap(h, fh)));
        expect(nearest).toBeLessThanOrEqual(16);
      }
      const colors = categoricalColors(12);
      expect(colors).toHaveLength(12);
      for (const c of colors) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(new Set(colors).size).toBe(colors.length);
    }
  });

  it("recomputes against the active theme after applyTheme (no stale memo)", () => {
    applyTheme("rose-pine");
    const dark = categoricalColors(5);
    applyTheme("dawn");
    const light = categoricalColors(5);
    expect(light).not.toEqual(dark);
    const avgL = (cols) => cols.reduce((sum, c) => sum + rgbToHsl(c)[2], 0) / cols.length;
    expect(avgL(dark)).toBeGreaterThan(avgL(light));
  });

  it("is deterministic for the same theme and count (identity stability)", () => {
    applyTheme("rose-pine");
    expect(categoricalColors(7)).toEqual(categoricalColors(7));
    expect(categoricalColors(4)).toEqual(categoricalColors(4));
  });
});
