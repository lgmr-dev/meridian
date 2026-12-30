import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { fetchFxRate } from "../utils/fetchFxRate";
import { T } from "../i18n";

export function useFxRates(baseCurrency, fieldCurrencies) {
  const [rates, setRates] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);

  const neededKey = [...new Set(fieldCurrencies || [])]
    .filter((c) => c && c !== baseCurrency)
    .join(",");
  const needed = useMemo(() => (neededKey ? neededKey.split(",") : []), [neededKey]);

  const fetchRates = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (!needed.length) {
      setRates({});
      setLoading(false);
      setError(null);
      abortRef.current = null;
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const results = await Promise.all(
        needed.map(async (ccy) => {
          const result = await fetchFxRate(ccy, baseCurrency, { signal: controller.signal });
          return { ccy, result };
        })
      );
      if (abortRef.current !== controller) return;

      const newRates = {};
      const failures = [];
      for (const { ccy, result } of results) {
        if (typeof result?.rate === "number" && Number.isFinite(result.rate) && result.rate > 0) {
          newRates[`${ccy}/${baseCurrency}`] = result.rate;
          newRates[`${baseCurrency}/${ccy}`] = 1 / result.rate;
        } else {
          failures.push(ccy);
        }
      }

      setRates(newRates);
      if (failures.length) {
        setError(T.common.fxRatesFailed.replace("{currencies}", failures.join(", ")));
      }
    } catch (e) {
      if (e.name === "AbortError") return;
      setError(e.message || T.common.fxRateFetchFailed);
    } finally {
      if (abortRef.current === controller) {
        setLoading(false);
        abortRef.current = null;
      }
    }
  }, [needed, baseCurrency]);

  useEffect(() => {
    fetchRates();
    return () => abortRef.current?.abort();
  }, [fetchRates]);

  const convert = useCallback(
    (amount, fromCcy, toCcy) => {
      if (amount == null || isNaN(amount)) return amount;
      if (!fromCcy || !toCcy || fromCcy === toCcy) return amount;

      const key = `${fromCcy}/${toCcy}`;
      const rate = rates[key];
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) return amount * rate;

      const invKey = `${toCcy}/${fromCcy}`;
      const invRate = rates[invKey];
      if (typeof invRate === "number" && Number.isFinite(invRate) && invRate > 0) {
        return amount / invRate;
      }

      return NaN;
    },
    [rates]
  );

  const convertSafe = useCallback(
    (amount, fromCcy, toCcy) => {
      const result = convert(amount, fromCcy, toCcy);
      return isNaN(result) ? amount : result;
    },
    [convert]
  );

  return { convert, convertSafe, rates, loading, error, refresh: fetchRates };
}
