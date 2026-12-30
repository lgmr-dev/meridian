import { useCallback, useRef, useState } from "react";

export default function useLatestState(initialValue) {
  const [state, setState] = useState(initialValue);
  const ref = useRef(state);
  const set = useCallback((value) => {
    if (typeof value === "function") throw new TypeError("useLatestState takes a value");
    ref.current = value;
    setState(value);
  }, []);
  return [state, ref, set];
}
