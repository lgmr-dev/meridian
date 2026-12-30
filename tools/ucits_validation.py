from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pandas as pd
import yfinance as yf

from server.platform.market_data.fx_history import fx_monthly_returns

PAIRS = [
    ("SPY", "VUSA.DE", "S&P 500 — Vanguard SPDR / VUSA (UCITS, distributing, 0.07% TER, Irish)"),
    ("SPY", "SXR8.DE", "S&P 500 — SPDR / iShares Core S&P 500 UCITS (accumulating, 0.07% TER, Irish) — cross-check"),
    (
        "TLT",
        "IS04.DE",
        "US Treasury 20+yr — iShares TLT / IS04 (UCITS dist, Irish; Yahoo's name says '20+yr' contrary to ticker hint)",
    ),
    ("QQQ", "EQQQ.DE", "NASDAQ-100 — Invesco QQQ / Invesco EQQQ UCITS (distributing, 0.30% TER)"),
]


def _monthly_returns(ticker: str, period: str = "20y") -> pd.Series:
    raw = yf.Ticker(ticker).history(period=period, auto_adjust=True)
    if raw.empty:
        return pd.Series(dtype=float, name=ticker)
    s = raw["Close"].resample("ME").last().dropna()
    s.index = s.index.to_period("M")
    return s.pct_change().dropna().rename(ticker)


def _synthesize_eur(us_ret: pd.Series, fx_ret: pd.Series) -> pd.Series:
    aligned = pd.concat([us_ret.rename("us"), fx_ret.rename("fx")], axis=1, join="inner")
    return ((1.0 + aligned["us"]) * (1.0 + aligned["fx"]) - 1.0).rename(f"{us_ret.name}_eur_synth")


def _stats(synth: pd.Series, real: pd.Series) -> dict:
    aligned = pd.concat([synth.rename("synth"), real.rename("real")], axis=1, join="inner").dropna()
    if aligned.empty:
        return {"months": 0}
    diff = aligned["synth"] - aligned["real"]
    synth_wealth = (1.0 + aligned["synth"]).prod()
    real_wealth = (1.0 + aligned["real"]).prod()
    trimmed = aligned.copy()
    if len(trimmed) > 6:
        cutoff_top = diff.abs().nlargest(2).min()
        trimmed = trimmed.loc[diff.abs() < cutoff_top]
    t_synth_wealth = (1.0 + trimmed["synth"]).prod()
    t_real_wealth = (1.0 + trimmed["real"]).prod()
    return {
        "months": len(aligned),
        "first": str(aligned.index.min()),
        "last": str(aligned.index.max()),
        "corr": float(aligned["synth"].corr(aligned["real"])),
        "mean_diff_monthly_bps": float(diff.mean() * 10_000),
        "std_diff_monthly_bps": float(diff.std() * 10_000),
        "max_abs_diff_monthly_bps": float(diff.abs().max() * 10_000),
        "annual_diff_pct": float(((1.0 + diff).prod() ** (12.0 / len(aligned)) - 1.0) * 100.0),
        "synth_wealth_per_eur": float(synth_wealth),
        "real_wealth_per_eur": float(real_wealth),
        "wealth_gap_pct": float((synth_wealth / real_wealth - 1.0) * 100.0),
        "wealth_gap_trimmed_pct": float((t_synth_wealth / t_real_wealth - 1.0) * 100.0),
        "trimmed_months": len(trimmed),
    }


def main() -> None:
    data_dir = Path(__file__).resolve().parent.parent / "data"
    print("Loading FX history from cache/FRED ...")
    fx_ret = fx_monthly_returns(data_dir)
    print(f"FX history: {len(fx_ret)} months, {fx_ret.index.min()} → {fx_ret.index.max()}\n")

    rows = []
    for us, eur, note in PAIRS:
        print(f"── {us} ↔ {eur}")
        print(f"   {note}")
        us_ret = _monthly_returns(us)
        eur_ret = _monthly_returns(eur)
        if us_ret.empty or eur_ret.empty:
            print(f"   ⚠ missing data: us={len(us_ret)} eur={len(eur_ret)}")
            continue
        synth = _synthesize_eur(us_ret, fx_ret)
        s = _stats(synth, eur_ret)
        s["pair"] = f"{us}/{eur}"
        rows.append(s)
        print(
            f"   {s['months']} aligned months ({s['first']} → {s['last']})\n"
            f"   corr={s['corr']:.4f}  mean_diff={s['mean_diff_monthly_bps']:+.2f} bps/mo"
            f"  std_diff={s['std_diff_monthly_bps']:.2f} bps/mo  max|diff|={s['max_abs_diff_monthly_bps']:.1f} bps\n"
            f"   compounded annual drift: {s['annual_diff_pct']:+.3f}% / yr\n"
            f"   €1 → €{s['synth_wealth_per_eur']:.4f} synth  vs  €{s['real_wealth_per_eur']:.4f} real"
            f"  (gap: {s['wealth_gap_pct']:+.2f}%; outlier-trimmed: {s['wealth_gap_trimmed_pct']:+.2f}%)\n"
        )

    if rows:
        df = pd.DataFrame(rows).set_index("pair")
        print("\nSummary:\n")
        print(
            df[["months", "corr", "mean_diff_monthly_bps", "std_diff_monthly_bps", "annual_diff_pct", "wealth_gap_pct"]]
            .round(
                {
                    "corr": 4,
                    "mean_diff_monthly_bps": 2,
                    "std_diff_monthly_bps": 2,
                    "annual_diff_pct": 3,
                    "wealth_gap_pct": 2,
                }
            )
            .to_string()
        )
        print()
        print("Interpretation:")
        print("- corr > 0.99 means the synthetic return series tracks the real UCITS series.")
        print("- mean_diff is the systematic per-month error. A few bps is expected from TER + WHT-treaty advantage.")
        print("- annual_diff is the compounded yearly drift. Positive means UCITS > synthetic (UCITS benefits).")


if __name__ == "__main__":
    main()
