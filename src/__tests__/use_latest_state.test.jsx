import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import useLatestState from "../hooks/useLatestState";

it("writes the ref before the render and rejects an updater function", () => {
  const { result } = renderHook(() => useLatestState(() => ({ value: 1 })));
  const [, ref, set] = result.current;
  let refDuringSet;
  act(() => {
    set({ value: 2 });
    refDuringSet = ref.current;
  });
  expect(refDuringSet).toEqual({ value: 2 });
  expect(result.current[0]).toBe(ref.current);
  expect(() => set((previous) => previous)).toThrow(TypeError);
  expect(result.current[0]).toEqual({ value: 2 });
  expect(ref.current).toEqual({ value: 2 });
});
