import { afterEach, describe, expect, it } from "vitest";
import { applyLang } from "../i18n";
import { fmt, fmtCcy, pct } from "../theme";
import { formatFixed, formatNumber, parseLocaleNumber } from "../utils/localeNumber";

describe("numbers in the application language", () => {
  afterEach(() => applyLang("en"));

  it("formats with the separators of the application language", () => {
    applyLang("en");
    expect(fmt(1234567)).toBe("$1.23M");
    expect(fmtCcy(-5400, "EUR")).toBe("-€5.4K");
    expect(pct(0.125)).toBe("12.5%");
    expect(formatFixed(1234.5, 2)).toBe("1234.50");
    expect(formatFixed(1.005, 2)).toBe("1.00");
    expect(formatNumber(20000)).toBe("20,000");

    applyLang("pt-BR");
    expect(fmt(1234567)).toBe("$ 1,23 mi");
    expect(fmtCcy(-5400, "BRL")).toBe("-R$ 5,4 mil");
    expect(fmtCcy(950, "EUR")).toBe("€ 950");
    expect(pct(0.125)).toBe("12,5%");
    expect(formatFixed(1234.5, 2)).toBe("1234,50");
    expect(formatFixed(1.005, 2)).toBe("1,00");
    expect(formatNumber(20000)).toBe("20.000");
  });

  it("parses the input text as the application language reads it", () => {
    applyLang("en");
    expect(parseLocaleNumber("36,000")).toBe(36000);
    expect(parseLocaleNumber("36.5")).toBe(36.5);
    expect(parseLocaleNumber("36,5")).toBeNull();

    applyLang("pt-BR");
    expect(parseLocaleNumber("36.000")).toBe(36000);
    expect(parseLocaleNumber("36,5")).toBe(36.5);
    expect(parseLocaleNumber("-1.234,56")).toBe(-1234.56);
    expect(parseLocaleNumber("36.5")).toBeNull();
    expect(parseLocaleNumber("12abc")).toBeNull();
    expect(parseLocaleNumber("")).toBeNull();
  });
});
