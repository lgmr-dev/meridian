// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("node:os");
  vi.resetModules();
});

it.each([
  [1, 1],
  [3, 1],
  [4, 2],
  [64, 2],
])("budgets %i available CPUs as %i test workers", async (cpus, workers) => {
  vi.resetModules();
  vi.doMock("node:os", async (importOriginal) => ({
    ...(await importOriginal()),
    availableParallelism: () => cpus,
  }));

  const { default: config } = await import("../../vite.config.js");

  expect(config.test.maxWorkers).toBe(workers);
  expect(config.test.testTimeout).toBeUndefined();
  expect(config.test.retry).toBeUndefined();
});
