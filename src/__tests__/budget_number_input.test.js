import { describe, expect, it } from "vitest";
import { formatPlainNumber, parseLocaleNumber } from "../utils/localeNumber";

describe("Budget locale-aware numeric input", () => {
  it.each(["en", "pt-BR"])("round-trips finite decimal editor values in %s", (lang) => {
    for (const value of [
      0,
      -0,
      1.0000000000000002,
      -1234.56789,
      1e-7,
      -1e21,
      Number.MIN_VALUE,
      Number.MAX_VALUE,
    ]) {
      const formatted = formatPlainNumber(value, lang);
      expect(formatted).not.toMatch(/[eE]/);
      expect(parseLocaleNumber(formatted, lang)).toBe(value === 0 ? 0 : value);
    }
    expect(formatPlainNumber(1e-7, lang)).toBe(lang === "pt-BR" ? "0,0000001" : "0.0000001");
  });

  it("requires the complete English input to be numeric", () => {
    expect(parseLocaleNumber("1,234.56", "en")).toBe(1234.56);
    expect(parseLocaleNumber("-0.5", "en")).toBe(-0.5);
    expect(parseLocaleNumber("12abc", "en")).toBeNull();
    expect(parseLocaleNumber("1,5", "en")).toBeNull();
    expect(parseLocaleNumber("-", "en")).toBeNull();
  });

  it("accepts Portuguese decimal commas without truncating them", () => {
    expect(parseLocaleNumber("1.234,56", "pt-BR")).toBe(1234.56);
    expect(parseLocaleNumber("-1,5", "pt-BR")).toBe(-1.5);
    expect(parseLocaleNumber("1.5", "pt-BR")).toBeNull();
    expect(formatPlainNumber(-1.5, "pt-BR")).toBe("-1,5");
  });
});
