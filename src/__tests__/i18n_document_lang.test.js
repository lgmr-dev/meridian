import { afterEach, expect, it } from "vitest";
import { applyLang } from "../i18n";

afterEach(() => applyLang("en"));

it("sets the page language to the app language", () => {
  applyLang("pt-BR");
  expect(document.documentElement.lang).toBe("pt-BR");
  applyLang("en");
  expect(document.documentElement.lang).toBe("en");
});
