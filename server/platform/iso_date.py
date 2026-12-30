import re as _re
from datetime import date


def _budget_valid_date(value) -> bool:
    if not isinstance(value, str) or not _re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return False
    try:
        date.fromisoformat(value)
        return True
    except ValueError:
        return False
