import { renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  localStorage.clear();
});

test("a money key without merge rules fails loudly instead of hydrating defaults", async () => {
  vi.resetModules();
  localStorage.setItem("meridian:networth", JSON.stringify({ snapshots: [{ id: "saved" }] }));
  const { default: usePersistedState } = await import("../hooks/usePersistedState");
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  expect(() => renderHook(() => usePersistedState("meridian:networth", { snapshots: [] }))).toThrow(
    "No persisted merge rules are registered for meridian:networth"
  );
  consoleError.mockRestore();
});

test("a second registration for a key fails and keeps the first rules", async () => {
  vi.resetModules();
  const { persistedKeyRules, registerPersistedKeyRules } =
    await import("../utils/persistedKeyRegistry");
  const first = { prepareLocal: (_prev, next) => next };
  registerPersistedKeyRules("meridian:synthetic-registry-key", first);

  expect(() =>
    registerPersistedKeyRules("meridian:synthetic-registry-key", { prepareLocal: () => null })
  ).toThrow("Persisted merge rules are already registered for meridian:synthetic-registry-key");
  expect(persistedKeyRules("meridian:synthetic-registry-key")).toBe(first);
});
