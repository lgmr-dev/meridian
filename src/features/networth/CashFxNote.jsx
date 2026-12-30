import { useMemo } from "react";
import { C, mono } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import InfoTip from "../../components/ui/InfoTip";
import formatCashAmount from "./formatCashAmount";
import { convertAmount, trustedFxRatesForSnapshot } from "./aggregateHoldings";

export default function CashFxNote({
  amount,
  currency,
  base,
  fxRates,
  snapshotDate,
  privacy,
  children,
}) {
  const locale = getActiveLocale();
  const conversion = useMemo(() => {
    const trusted = trustedFxRatesForSnapshot({ date: snapshotDate, fxRates });
    const value = convertAmount(amount, currency, base, trusted);
    const quote = convertAmount(1, currency, base, trusted, { includeQuotePairs: true });
    const pairs = quote.ok ? quote.quotePairs.map((pair) => ({ ...trusted[pair], pair })) : [];
    return { value, quote, pairs };
  }, [amount, currency, base, fxRates, snapshotDate]);
  if (privacy || currency === base) return children || null;
  const rate = (value) =>
    new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 }).format(value);
  const day = (value) =>
    new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${value}T00:00:00Z`));
  const days = [...new Set(conversion.pairs.map((entry) => entry.date))].sort();
  const dates = days.length
    ? days[0] === days.at(-1)
      ? day(days[0])
      : `${day(days[0])} – ${day(days.at(-1))}`
    : null;
  const quoteAvailable = conversion.quote.ok && conversion.quote.value > 0 && dates;

  return (
    <div>
      <div
        data-testid="cash-primary-line"
        style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}
      >
        {children}
        {quoteAvailable && (
          <InfoTip
            label={T.netWorth.holdings.cashFxDetails}
            text={
              <div data-testid="cash-fx-details" style={{ fontSize: 12, lineHeight: 1.4 }}>
                <div>{`1 ${currency} ≈ ${rate(conversion.quote.value)} ${base}`}</div>
                <div>{T.netWorth.holdings.cashFxDate.replace("{date}", dates)}</div>
              </div>
            }
          />
        )}
      </div>
      <div
        data-testid="cash-fx-note"
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          columnGap: 4,
          rowGap: 2,
          fontSize: 10,
          lineHeight: 1.3,
          color: C.textDim,
          overflowWrap: "anywhere",
          ...mono,
        }}
      >
        <span style={{ position: "relative" }}>
          {conversion.value.ok && (
            <span style={{ position: "absolute", right: "100%", paddingRight: 4 }}>≈</span>
          )}
          <span data-testid="cash-converted-value">
            {conversion.value.ok
              ? `${formatCashAmount(conversion.value.value)} ${base}`
              : `— ${base}`}
          </span>
        </span>
        {!quoteAvailable && <span>{T.netWorth.holdings.cashFxUnavailable}</span>}
      </div>
    </div>
  );
}
