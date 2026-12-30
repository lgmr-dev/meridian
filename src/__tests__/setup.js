import "@testing-library/jest-dom";
import "../persistedKeyRules.js";

if (globalThis.document) {
  globalThis.ResizeObserver ??= class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.fonts ??= Object.assign(new globalThis.EventTarget(), { ready: Promise.resolve() });
}

try {
  Object.defineProperty(globalThis, "localStorage", {
    value: window.localStorage,
    configurable: true,
    writable: true,
  });
} catch {}
