import { useCallback, useEffect, useRef, useState } from "react";
import { API } from "../../constants";
import {
  isStockSelectionTickerSupportedForSource,
  normalizeStockSelectionTicker,
} from "./stockSelectionContract";

export default function useTickerValidation(dataSource) {
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const timerRef = useRef(null);
  const controllerRef = useRef(null);
  const generationRef = useRef(0);
  const source = dataSource || "yfinance";

  const cancel = useCallback(() => {
    generationRef.current += 1;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setValidating(false);
  }, []);

  useEffect(() => {
    cancel();
    setValidationResult(null);
    return cancel;
  }, [cancel, source]);

  const validateTicker = useCallback(
    (rawTicker) => {
      cancel();
      const ticker = normalizeStockSelectionTicker(rawTicker);
      setValidationResult(null);
      if (!ticker) return;
      if (!isStockSelectionTickerSupportedForSource(ticker, source)) {
        setValidationResult({ valid: false, name: null, requestKey: `${source}:${ticker}` });
        return;
      }

      const requestKey = `${source}:${ticker}`;
      const unavailable = { valid: false, name: null, error: "unavailable", requestKey };
      const generation = generationRef.current;
      setValidating(true);
      timerRef.current = setTimeout(async () => {
        const controller = new AbortController();
        controllerRef.current = controller;
        try {
          const response = await fetch(
            `${API}/api/validate-ticker?ticker=${encodeURIComponent(ticker)}&data_source=${source}`,
            { signal: controller.signal }
          );
          const data = response.ok ? await response.json() : null;
          if (generationRef.current !== generation || controller.signal.aborted) return;
          setValidationResult(
            typeof data?.valid === "boolean"
              ? { valid: data.valid, name: data.name || null, requestKey }
              : unavailable
          );
        } catch (error) {
          if (error?.name === "AbortError" || generationRef.current !== generation) return;
          setValidationResult(unavailable);
        } finally {
          if (generationRef.current === generation && !controller.signal.aborted) {
            setValidating(false);
            controllerRef.current = null;
          }
        }
      }, 500);
    },
    [cancel, source]
  );

  const isValidated = useCallback(
    (rawTicker) =>
      !validating &&
      validationResult?.valid === true &&
      validationResult.requestKey === `${source}:${normalizeStockSelectionTicker(rawTicker)}`,
    [source, validating, validationResult]
  );

  return { validateTicker, validating, validationResult, isValidated, cancel };
}
