import re as _re

_TICKER_REGEX = _re.compile(r"^[A-Z0-9.\-^]+$")
_MAX_TICKER_LENGTH = 20


def _validate_tickers_regex(
    values: list[str],
    *,
    canonicalize: bool = False,
    max_length: int | None = None,
) -> list[str]:
    limit = max_length or _MAX_TICKER_LENGTH
    cleaned = [(t or "").strip().upper() for t in values]
    bad = [t for t in cleaned if not _TICKER_REGEX.match(t)]
    if bad:
        raise ValueError(f"tickers must match {_TICKER_REGEX.pattern} — invalid: {bad[:5]}")
    too_long = [t for t in cleaned if len(t) > limit]
    if too_long:
        raise ValueError(f"tickers must be at most {limit} characters — invalid: {too_long[:5]}")
    return cleaned if canonicalize else values


def _reject_duplicate_tickers(values: list[str], field_name: str) -> None:
    seen: set[str] = set()
    dups: list[str] = []
    for ticker in values:
        t = ticker.upper()
        if t in seen and t not in dups:
            dups.append(t)
        seen.add(t)
    if dups:
        raise ValueError(f"{field_name} contains duplicate tickers: {dups[:5]} — combine into one entry")
