import { useEffect, useRef, useState } from "react";
import { formatRounded } from "../../utils/localeNumber";
import { API } from "../../constants";
import { T } from "../../i18n";
import { C, mono, sans } from "../../theme";
import {
  normalizeMarginRateQuote,
  readMarginRateQuote,
  writeMarginRateQuote,
} from "./marginRateCache";

const BROKER_SPREAD = { EUR: 0.01, USD: 0.015 };

const ratePercent = (value) => `${formatRounded(value * 100, 4)}%`;

export default function MarginRateControl({ denomination, currentRate, onRate }) {
  const currency = denomination === "EUR" ? "EUR" : "USD";
  const brokerSpread = BROKER_SPREAD[currency];
  const [rateInfo, setRateInfo] = useState(() => readMarginRateQuote(currency));
  const [rateFetching, setRateFetching] = useState(false);
  const [rateError, setRateError] = useState(false);
  const requestIdRef = useRef(0);
  const cachedRatePercent = Number.isFinite(rateInfo?.total)
    ? Number((rateInfo.total * 100).toFixed(2))
    : null;
  const activeRateInfo =
    rateInfo?.currency === currency &&
    Number.isFinite(currentRate) &&
    currentRate === cachedRatePercent
      ? rateInfo
      : null;

  useEffect(() => {
    requestIdRef.current += 1;
    setRateInfo(readMarginRateQuote(currency));
    setRateError(false);
    setRateFetching(false);
  }, [currency]);

  const fetchRate = async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setRateFetching(true);
    setRateError(false);
    try {
      const params = new URLSearchParams({
        currency,
        broker_spread: String(brokerSpread),
      });
      const response = await fetch(`${API}/api/margin-rate?${params.toString()}`);
      const data = response.ok ? normalizeMarginRateQuote(await response.json(), currency) : null;
      if (!data) throw new Error("margin rate unavailable");
      if (requestIdRef.current !== requestId) return;
      onRate(Number((data.total * 100).toFixed(2)));
      setRateInfo(data);
      writeMarginRateQuote(data);
    } catch {
      if (requestIdRef.current !== requestId) return;
      setRateInfo(null);
      setRateError(true);
    } finally {
      if (requestIdRef.current === requestId) setRateFetching(false);
    }
  };

  const displayedSpread = Number.isFinite(activeRateInfo?.spread)
    ? activeRateInfo.spread
    : brokerSpread;

  return (
    <div style={{ marginTop: 2, marginBottom: 4 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={fetchRate}
          disabled={rateFetching}
          style={{
            background: "none",
            border: `1px solid ${C.muted}`,
            borderRadius: 6,
            color: C.accent3,
            cursor: rateFetching ? "wait" : "pointer",
            fontSize: 12,
            padding: "2px 8px",
            ...sans,
            opacity: rateFetching ? 0.5 : 1,
          }}
        >
          {rateFetching ? "…" : T.optimize.fetchRate}
        </button>
        {!activeRateInfo && (
          <span style={{ fontSize: 11, color: C.textDim, ...mono }}>
            {T.optimize.brokerSpread} {ratePercent(displayedSpread)}
          </span>
        )}
      </div>
      {activeRateInfo && (
        <div aria-live="polite" style={{ fontSize: 11, color: C.textDim, marginTop: 3, ...mono }}>
          {activeRateInfo.source}
          {activeRateInfo.as_of ? ` ${activeRateInfo.as_of}` : ""} · {T.optimize.rateBenchmark}{" "}
          {ratePercent(activeRateInfo.benchmark)} + {T.optimize.brokerSpread.toLowerCase()}{" "}
          {ratePercent(displayedSpread)} = {ratePercent(activeRateInfo.total)}
        </div>
      )}
      {rateError && (
        <div role="alert" style={{ fontSize: 11, color: C.danger, marginTop: 3, ...mono }}>
          {T.optimize.rateFetchFailed}
        </div>
      )}
    </div>
  );
}
