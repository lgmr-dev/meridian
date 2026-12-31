#!/usr/bin/env python3
"""Redacted privacy audit for repository contents and git history.

The tool intentionally reports categories and locations, not matched values or
line excerpts. That makes the report commit-safe while still giving maintainers
enough information to remediate tracked files and history.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import itertools
import json
import os
import re
import stat
import subprocess
import sys
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from html import unescape
from pathlib import Path
from unicodedata import normalize
from urllib.parse import unquote

MAX_DEFAULT_BYTES = 1_000_000
MAX_DEFAULT_SAMPLES = 80
METADATA_TYPES = frozenset({"commit", "tag"})
INVENTORY_CATEGORIES = frozenset({"generated_dependency_or_cache"})
ALLOWED_LOCAL_SECRET_CONFIG = frozenset(
    {
        ".env.example",
        ".env.desktop",
    }
)

SECRET_ASSIGNMENT_RE = (
    r"(?i)\b("
    r"api[_-]?key|access[_-]?token|auth[_-]?token|bearer[_-]?token|"
    r"client[_-]?secret|secret[_-]?key|password|passwd|private[_-]?key"
    r")\b\s*[:=]\s*['\"]?[^'\"\s]{8,}"
)


@dataclass(frozen=True)
class Rule:
    name: str
    severity: str
    description: str
    regex: re.Pattern[str]
    is_valid: Callable[[str], bool] = lambda _: True
    spans_lines: bool = False

    def valid_matches(self, text: str) -> list[re.Match[str]]:
        matches = []
        position = 0
        while match := self.regex.search(text, position):
            if self.is_valid(match.group()):
                matches.append(match)
                position = match.end()
            else:
                position = match.start() + 1
        return matches

    def matches(self, text: str) -> bool:
        return self.regex.search(text) is not None and bool(self.valid_matches(text))

    def redact(self, text: str, replacement: str) -> str:
        for match in reversed(self.valid_matches(text)):
            text = text[: match.start()] + replacement + text[match.end() :]
        return text


@dataclass(frozen=True)
class Finding:
    surface: str
    severity: str
    category: str
    path: str
    source: str
    detail: str
    line: int | None = None
    object_id: str | None = None

    @property
    def location(self) -> str:
        if self.line is None:
            return self.path
        return f"{self.path}:{self.line}"


@dataclass(frozen=True)
class ScanStats:
    surface: str
    files_seen: int = 0
    files_scanned: int = 0
    files_skipped: int = 0
    bytes_scanned: int = 0


GOOGLE_DRIVE_PREFIX = "Google" + "Drive-"
PUBLIC_DOMAINS = r"(?:example\.com|meridian-test\.invalid|users\.noreply\.github\.com)"
SERVICE_ADDRESSES = r"noreply@github\.com|support@github\.com|noreply@anthropic\.com|noreply@openai\.com"
EMAIL_START = (
    r"(?<![\w.%+-])"
    r"(?![\w.%+-]+@\d+x\.(?:png|jpe?g|webp|ico)(?![^\W_]|-|\.[^\W_]))"
)
EMAIL_ADDRESS = r"[\w.%+-]+@(?:[^\W_]|[.-])+\.[^\W\d_]{2,}(?![^\W_])"
EMAIL_PATTERN = EMAIL_START + EMAIL_ADDRESS
EMAIL_FINDING_PATTERN = (
    EMAIL_START + r"(?![\w.%+-]+@" + PUBLIC_DOMAINS + r"(?![^\W_]|-|\.[^\W_]))"
    r"(?!git@[\w.-]+[:/])(?!(?<=[<|\"])(?-i:" + SERVICE_ADDRESSES + r")[>|\"])" + EMAIL_ADDRESS
)
WINDOWS_USER = r"(?:[A-Za-z]:\\|(?<![A-Za-z0-9])[A-Za-z]:/|\\[\w.$-]+(?:\\[\w.$-]+)?\\)(?i:Users|home)[\\/][\w.-]+"
FOLDER_NAME_RE = re.compile(
    r"(?<![A-Za-z0-9_-])(?:[A-Za-z]-)?-(home|Users)-(?!(?:example|runner)[-/])[A-Za-z0-9_]+(?=[-/])"
)
REAL_DATA_FILENAME_PATTERN = (
    r"(?:^|/)(?:"
    r"U\d+(?:[_\.]U\d+)*(?:[_\.]\d{4})?(?:[_\.](?:executions|trades|dividends))?\."
    r"(?:csv|xlsx?|pdf)|"
    r"[^/]*(?:Extrato\s+B3|informe|rendimentos|darf|"
    r"b3_capgains|vorabpauschale)[^/]*\.(?:csv|xlsx?|pdf|json)|"
    r"[^/]*SUMMARY[^/]*\.(?:csv|xlsx?|pdf)|"
    r"meridian-(?:budget|networth)-\d[^/]*\.json|"
    r"(?:retirement|realestate|backtest|optimize|explore|stockselection|networth|budget|tax|scenarios|visibleTabs"
    r"|dataSource|denomination)(?:[ .(-][^/]*)?\.(?:json|bak)|"
    r"BRIEF\.md"
    r")$"
)


IBAN_LENGTHS = {
    country: length
    for length, countries in {
        15: "NO",
        16: "BE",
        18: "DK FI FK FO GL NL SD",
        19: "MK SI",
        20: "AT BA EE KZ LT LU MN XK",
        21: "CH HR LI LV",
        22: "BG BH CR DE GB GE IE ME RS VA",
        23: "AE GI IL IQ OM SO TL",
        24: "AD CZ ES MD PK RO SA SE SK TN VG",
        25: "LY PT ST",
        26: "IS TR",
        27: "BI DJ FR GR IT MC MR SM",
        28: "AL AZ BY CY DO GT HN HU LB NI PL SV",
        29: "BR EG PS QA UA",
        30: "JO KW MU YE",
        31: "MT SC",
        32: "LC",
        33: "RU",
    }.items()
    for country in countries.split()
}


def _is_iban(text: str) -> bool:
    groups = re.split(r"[^A-Z0-9]+", text.upper())
    prefixes = ("".join(groups[:count]) for count in range(1, len(groups) + 1))
    return any(
        IBAN_LENGTHS.get(iban[:2]) == len(iban)
        and int("".join(str(int(char, 36)) for char in iban[4:] + iban[:4])) % 97 == 1
        for iban in prefixes
    )


def _is_taxpayer_number(text: str) -> bool:
    digits = [int(char) for char in re.sub(r"\D", "", text)]
    if len(set(digits)) == 1:
        return False
    is_brazilian = all(
        sum(digit * weight for digit, weight in zip(digits, range(count + 1, 1, -1), strict=False)) * 10 % 11 % 10
        == digits[count]
        for count in (9, 10)
    )
    product = 10
    for digit in digits[:10]:
        product = ((digit + product) % 10 or 10) * 2 % 11
    is_german = (11 - product) % 10 == digits[10]
    return is_brazilian or is_german


ACCOUNT_RULES: tuple[Rule, ...] = (
    Rule(
        "bank_account",
        "high",
        "IBAN with the length of its country and a valid checksum",
        re.compile(
            r"(?<![A-Z0-9])[A-Z]{2}\d{2}[A-Z0-9]*(?:[\s\u00a0\u2000-\u202f\u205f\u3000#*>/|+-]+[A-Z0-9]+){0,30}(?![A-Z0-9])",
            re.IGNORECASE | re.ASCII,
        ),
        _is_iban,
        spans_lines=True,
    ),
    Rule(
        "broker_account",
        "high",
        "Interactive Brokers account number that is not a synthetic U<digit>0000... number",
        re.compile(r"(?<![A-Za-z0-9])(?:U|(?<!\\)u)(?!\d0000)\d{7,8}(?![A-Za-z0-9])"),
    ),
    Rule(
        "taxpayer_number",
        "high",
        "Brazilian CPF or German tax ID with valid check digits",
        re.compile(
            r"(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)"
            r"|(?:cpf|idnr|identifi[ck]ations?[ _-]?num|tax[ _-]?id|steuer\D{0,10}id)\D{0,40}\d(?:[ .-]?\d){10}(?!\d)",
            re.IGNORECASE | re.ASCII,
        ),
        _is_taxpayer_number,
        spans_lines=True,
    ),
)


SECRET_NAME = (
    r"(?i:(?:api|access|private|secret)[ _-]?key|token|secret|password|passwd|pwd|passphrase|bearer"
    r"|credentials\b[^{}]{0,4000}\{[^{}]{0,20}\bvalue|(?<=[\"'])candidate)"
    r"[\s\"'`*:=|>#+-]{1,40}(?:is[\s\"'`*:]{1,5})?"
)


def _is_random_assignment(text: str) -> bool:
    value = re.sub(SECRET_NAME, "", text, count=1)
    digits = sum(char.isdigit() for char in value)
    has_both_cases = value != value.lower() and value != value.upper()
    return any(char.isalpha() for char in value) and digits >= (1 if has_both_cases else 2)


SECRET_RULES: tuple[Rule, ...] = (
    Rule(
        "private_key",
        "critical",
        "Private key material marker",
        re.compile(r"-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----"),
    ),
    Rule(
        "github_token",
        "critical",
        "GitHub personal or app token shape",
        re.compile(r"(?<![A-Za-z0-9])(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{30,}\b"),
    ),
    Rule(
        "aws_access_key",
        "critical",
        "AWS access key id shape",
        re.compile(r"(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    ),
    Rule(
        "openai_token",
        "critical",
        "OpenAI API token shape",
        re.compile(r"(?<![A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{20,}\b"),
    ),
    Rule(
        "stripe_live_secret",
        "critical",
        "Stripe live secret key shape",
        re.compile(r"(?<![A-Za-z0-9])[rs]k_live_[A-Za-z0-9]{20,}\b"),
    ),
    Rule(
        "slack_token",
        "critical",
        "Slack token shape",
        re.compile(r"(?<![A-Za-z0-9])(?:xox[baprs]|xapp)-[A-Za-z0-9-]{20,}\b"),
    ),
    Rule(
        "service_token",
        "critical",
        "Token shape of GitLab, npm, PyPI, Google, Hugging Face, SendGrid, Telegram, Tailscale, age or a JWT",
        re.compile(
            r"(?<![A-Za-z0-9])(?:glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36}|pypi-[\w-]{50,}|AIza[\w-]{35}|"
            r"GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|hf_[A-Za-z0-9]{30,}|SG\.[\w-]{16,}\.[\w-]{16,}|"
            r"\d{8,10}:AA[\w-]{33}|tskey-[\w-]{16,}|AGE-SECRET-KEY-1[A-Z0-9]{50,}|"
            r"eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,})"
        ),
    ),
    Rule(
        "assigned_secret",
        "critical",
        "Key, token or password with a random value of 12 or more characters",
        re.compile(
            SECRET_NAME
            + r"(?!https?://|synthetic)(?:(?<=(?P<quote>['\"`]))(?:(?!(?P=quote))\S|(?<=\w) (?=\w)){12,256}(?=(?P=quote))"
            r"|[^\s'\"`,;<>{}()\[\]|]{12,256})"
        ),
        _is_random_assignment,
        spans_lines=True,
    ),
    Rule(
        "url_password",
        "critical",
        "Password in a URL",
        re.compile(r"://(?!user:pass@)[\w.%+-]{1,64}:(?!\$)[^\s/@'\"<>{}]{3,128}@"),
    ),
)

CONTENT_RULES: tuple[Rule, ...] = (
    *SECRET_RULES,
    Rule(
        "personal_email",
        "high",
        "Email address in repository content",
        re.compile(EMAIL_FINDING_PATTERN, re.IGNORECASE),
    ),
    Rule(
        "shell_prompt",
        "high",
        "Account and host name of a shell prompt or a remote path",
        re.compile(
            r"(?:(?<![A-Za-z0-9._%-])|(?<=^-))(?!(?:git|user|runner|example)@)[A-Za-z0-9._-]+@[A-Za-z0-9.-]+"
            r"(?::(?=[~/])|(?: [^\s\]]+){1,4}(?:\]| )[%$#](?: |$))"
            r"|\b(?:ssh://|(?:ssh|scp|sftp|rsync|ssh-copy-id)\b[^\r\n@]{0,80} )(?!(?:git|user|runner|example)@)[\w.-]+@"
            r"(?!v?\d+(?:\.\d+){0,2}(?!\.?\w))[\w.-]+"
        ),
    ),
    Rule(
        "personal_posix_path",
        "high",
        "Absolute local user path in repository content",
        re.compile(r"/Users/(?!(?:example|runner)(?:/|\b))[\w.-]+(?:/[^\s)>\]\"']*)?"),
    ),
    Rule(
        "personal_linux_path",
        "high",
        "Absolute Linux home path in repository content",
        re.compile(
            r"(?:(?<![A-Za-z0-9.~-])|(?<=/var)|(?<=/export)|(?<=://file)|(?<=-[BFILo])|(?<=-isystem)|(?<=-iquote)|(?<=-idirafter)|(?<=-isysroot)|(?<=\b[ab])|(?<=^-))/home/(?!(?:example|runner)(?![\w.-]))[\w.-]+"
        ),
    ),
    Rule(
        "personal_folder_name",
        "high",
        "Folder name that an agent makes from a home path",
        FOLDER_NAME_RE,
    ),
    Rule(
        "personal_windows_path",
        "high",
        "Absolute Windows user path in repository content",
        re.compile(WINDOWS_USER + r"(?:\\[^\s)>\\]\"']*)?"),
    ),
    Rule(
        "google_drive_account_path",
        "high",
        "Google Drive account mount path in repository content",
        re.compile(GOOGLE_DRIVE_PREFIX + r"[^\s/\\)>\]\"']+"),
    ),
    *ACCOUNT_RULES,
)

IDENTITY_RULE = Rule(
    "identity_address",
    "high",
    "Author, committer, tagger or trailer address that is not public",
    re.compile(
        r"^(?:(?:author|committer|tagger) |[A-Za-z-]+-by:)[^<@]*"
        r"(?:@|<(?!(?:[^<>@\s]+@" + PUBLIC_DOMAINS + r"|" + SERVICE_ADDRESSES + r")>))",
        re.IGNORECASE | re.ASCII,
    ),
)
MONTH = r"(?i:jan|feb|fev|mar|mär|apr|abr|may|mai|jun|jul|aug|ago|sep|set|oct|okt|out|nov|dec|dez)[^\W\d_]{0,7}\.?"
DATE_FIELD = (
    r"(?<![\w./-])(?:\d{4}-\d\d-\d\d|\d{4}/\d\d/\d\d|20\d\d[01]\d[0-3]\d|\d\d\.\d\d\.\d\d|\d\d/\d\d/\d\d"
    r"|\d{1,2}\.\d{1,2}\.\d{4}|\d{1,2}/\d{1,2}/\d{4}|\d{1,2}-\d{1,2}-\d{4}"
    r"|\d{1,2}\.?[ -]" + MONTH + r"[ -]\d{4}|" + MONTH + r" \d{1,2}, \d{4})"
    r"(?: \d\d:\d\d(?::\d\d)?)?(?![\w/-]|\.\d)"
)
CURRENCY = r"(?:R\$|US\$|[€$£]|EUR|USD|BRL|GBP|CHF|CAD|AUD|JPY|SEK|NOK|DKK|PLN)"
SIGNED_CURRENCY = r"(?:[+-]\s?)?" + CURRENCY
NUMBER = r"\d[\d.,]*(?: \d{3}(?!\d)[\d.,]*)*"
EXACT_AMOUNT = r"(?:\d{1,3}(?: \d{3}){1,4}|\d[\d.,]{0,15})[.,]\d\d(?!\d)"
SIGN = r"[+-](?: (?=[\d. ]{1,20},\d\d(?!\d)))?"
AMOUNT_FIELD_RE = re.compile(
    r"[\s\"'`*]*(?:" + SIGNED_CURRENCY + r"\s?)?(?:[+-]\s?)?" + NUMBER + r"[+-]?\s?" + CURRENCY + r"?[\s\"'`*]*$"
    r"|(?:[+-]\s?\d[\d.,]*|" + EXACT_AMOUNT + r"|" + SIGNED_CURRENCY + r"\s?(?:[+-]\s?)?\d[\d.,]*)\s"
    r"|[+-]?\d[\d.,]*[\"'`]"
)
MONEY_RE = re.compile(EXACT_AMOUNT + r"|" + CURRENCY)
PRINTED_AMOUNT_RE = re.compile(
    r"\s(?:" + SIGN + EXACT_AMOUNT + r"|" + EXACT_AMOUNT + r"(?:[+-]?\s?" + CURRENCY + r"|\s?[+-](?!\S))"
    r"|" + SIGNED_CURRENCY + r"\s?(?:[+-]\s?)?" + EXACT_AMOUNT + r")"
)
REAL_LINE = r"^(?!.*(?:[;,\t|·:\"'`]|^|" + DATE_FIELD + r")[\s\"'`*]{0,5}(?i:synthetic))"
LINE_MARKS = r"[ \t>*+|`-]*"
DATE_LINE = DATE_FIELD + r"[ \t*|`]*"
AMOUNT_LINE = (
    LINE_MARKS + r"(?:\w[\w ]{0,30}:[ \t*`]*)?"
    r"(?:(?:[A-Z]{3}|R\$|[€$£]) ?(?:[+-] ?)?"
    + NUMBER
    + r"[+-]?|(?:[+-] ?)?"
    + NUMBER
    + r"[+-]? ?(?:[A-Z]{3}|R\$|[€$£])"
    r"|" + SIGN + EXACT_AMOUNT + r"|" + EXACT_AMOUNT + r"(?:-|(?<=,\d\d)\+))[ \t*|`]*"
)
OTHER_LINES = r"\n(?:[^\n]{0,200}\n){0,6}?"
csv.field_size_limit(sys.maxsize)


def _is_statement_row(line: str) -> bool:
    """Return whether a line holds a date, an amount and a text as separate fields."""
    line = re.sub(r"[\r\[\]()]", " ", line)
    for text, separator in itertools.product((line, line.replace('"', "")), ";,\t|·"):
        fields = next(csv.reader([text], delimiter=separator, skipinitialspace=True), [])
        others = [field for field in fields if re.search(DATE_FIELD + r"[\s\"'`*]*$", field) is None]
        amounts = [field for field in others if AMOUNT_FIELD_RE.match(field)]
        has_text = any(re.search(r"[^\W\d_]", field) for field in others if field not in amounts)
        has_money = separator in ";,\t" or MONEY_RE.search(separator.join(others)) is not None
        if len(others) < len(fields) and amounts and has_text and has_money:
            return True
    date = re.match(r"[\s>*+\"'`-]*" + DATE_FIELD + r"\s", line)
    amount = PRINTED_AMOUNT_RE.search(line, date.end() - 1) if date else None
    return amount is not None and re.search(r"[^\W\d_]", line[date.end() : amount.start()]) is not None


TEXT_RULES = (
    *CONTENT_RULES,
    Rule(
        "statement_row",
        "high",
        "Row of a bank or broker statement",
        re.compile(REAL_LINE + r".*?" + DATE_FIELD + r".*"),
        _is_statement_row,
    ),
    Rule(
        "transaction_record",
        "high",
        "Transaction in the form of a broker report, the import review or a JSON record",
        re.compile(
            REAL_LINE + r".*?(?:[A-Z][\w &/()-]{2,60},Data,\S|· " + CURRENCY + r" [+-]?\d"
            r"|(?i:\bpayee[\"']?\s*:\s*[\"'](?!(?:Payee|Beneficiário)[\"'])[^\"'\r\n]*[^\W\d_])"
            r"|(?i:[\"']amount[\"']\s*:\s*[\"']?[+-]?(?!0(?![.,\d]))\d))"
        ),
    ),
    Rule(
        "statement_lines",
        "high",
        "Transaction in the import review, with its date and its amount on separate lines",
        re.compile(
            DATE_LINE + OTHER_LINES + AMOUNT_LINE + r"(?=\n|$)"
            r"|(?:^|(?<=\n))" + AMOUNT_LINE + OTHER_LINES + r"[^\n]{0,200}?" + DATE_LINE + r"(?=\n|$)"
        ),
        lambda text: re.search(r"(?i)\n" + LINE_MARKS + r"(?:\w+: )?synthetic", text) is None,
        spans_lines=True,
    ),
    Rule(
        "exported_configuration",
        "high",
        "Accounts or monthly entries of an exported Meridian configuration",
        re.compile(
            r"[\"'](?:accounts[\"'][\s>]*:[\s>]*\[[\s>]*\{|years[\"'][\s>]*:[\s>]*\{[\s>]*[\"']\d{4}[\"'][\s>]*:[\s>]*\{"
            r"|manualEntries[\"'][\s>]*:[\s>]*\{(?=[\s>]*[\"'][^\n]{1,200}?[\"'][\s>]*:[\s>]*-?[\d.]{0,20}[1-9])"
            r"|values[\"'][\s>]*:[\s>]*\{(?=[\s>]*[\"'][^\n]{1,200}?[\"'][\s>]*:[\s>]*\[[\s>]*(?:-?\d|null)))"
            r"[\s>]*[\"'](?![^}]{0,2500}(?:\}[\s>]*,[\s>]*[\"'](?:value|manualEntry)ItemIds[\"'][\s>]*:[\s>]*\{[^}]{0,2500})?"
            r":[\s>]*[\"'][^\"'\n]{0,100}\b(?i:demo|synthetic)\b)"
            r"|[\"']person[\"'][\s>]*:[\s>]*[\"'](?!(?i:demo|synthetic)\b)[^\"'\n]*[^\W\d_]"
        ),
        spans_lines=True,
    ),
    Rule(
        "account_number",
        "high",
        "Labelled number of a bank account",
        re.compile(
            r"\b(?:conta(?: corrente)?|konto(?:nummer|-?nr)|account (?:number|no))\b[\s\"'`*:#=.|]{0,10}(?:(?:is|ist|lautet|é) )?(?!0+(?:-0)?\b)\d{5,12}(?:-[\dx])?\b",
            re.IGNORECASE,
        ),
    ),
    Rule(
        "export_name",
        "high",
        "Name of a broker, bank or tax export",
        re.compile(
            r"(?:(?<![\w.()-])[\w.()-]*(?:informe|rendimentos|darf|b3_capgains|vorabpauschale|kontoauszug|steuerbescheinigung)|(?<!\w)Extrato\s+B3|(?<!\w)meridian-(?:budget|networth)-\d)[\w.() -]{0,80}"
            r"\.(?:csv|xlsx?|pdf|json)\b|(?<![\w.()-])[\w.()-]*SUMMARY[\w.() -]{0,80}\.(?:csv|xlsx?|pdf)\b",
            re.IGNORECASE,
        ),
    ),
)
IDENTITY_RULES = (*TEXT_RULES, IDENTITY_RULE)
TEST_PATH_RE = re.compile(r"(?:^|/)(?:tests|__tests__)/")

PATH_RULES: tuple[Rule, ...] = (
    Rule(
        "browser_profile",
        "critical",
        "Browser profile or cloned profile directory",
        re.compile(r"(^|/)\.meridian(?:-playwright-profile)?(/|$)"),
    ),
    Rule(
        "local_secret_config",
        "critical",
        "Local secret/config file path",
        re.compile(r"(^|/)(?:\.env(?:\..*)?|\.secrets\.json|\.meridian\.json|Makefile\.local)$"),
    ),
    Rule(
        "personal_data_dir",
        "high",
        "Repository-local personal data directory",
        re.compile(r"^(?:data|example)(?:/|$)"),
    ),
    Rule(
        "sample_capture_or_export",
        "high",
        "Capture/export/screenshot/report path",
        re.compile(r"(^|/)(?:captures?|screenshots?|exports?|reports?|data/samples)(/|$)"),
    ),
    Rule(
        "real_data_filename",
        "high",
        "Broker, tax, export, or generated filing filename that needs private-data review",
        re.compile(REAL_DATA_FILENAME_PATTERN, re.IGNORECASE),
    ),
    Rule(
        "financial_artifact_file",
        "high",
        "CSV/XLSX/PDF/log/image artifact that needs synthetic-data review",
        re.compile(r"(?i)\.(?:csv|xlsx?|pdf|log|png|jpe?g|webp)$"),
    ),
    Rule(
        "generated_dependency_or_cache",
        "low",
        "Generated dependency/build/cache path inventoried without content scanning",
        re.compile(
            r"(^|/)(?:node_modules|dist|\.venv(?:-desktop)?|\.ruff_cache|\.pytest_cache|__pycache__|"
            r"src-tauri/(?:binaries|target)|desktop/(?:build|dist))(/|$)"
        ),
    ),
)

CONTENT_SKIP_ROOTS = {
    ".git",
    ".pytest_cache",
    ".ruff_cache",
    ".venv",
    ".venv-desktop",
    "__pycache__",
    "dist",
    "node_modules",
}
ICON_PREFIX = "src-tauri/icons/"
REVIEWED_BINARY_BLOBS = {
    "2183f0dea974a189db66847f30308660bf4183b3",
    "ad682f9e32577e965c16ce025344a220380daed5",
    "23cbd87b1498bc6b9c32fd7ec06225c628034dd2",
    "69405c8dbf0eaf27bf18fadd6924555d1c36ea84",
    "43216f9cb9d87415ee8f21c89efb41a893c76cc6",
}
SENSITIVE_BINARY_ROOTS = {".meridian", ".meridian-playwright-profile"}
CONTENT_SKIP_PREFIXES = ("desktop/build/", "desktop/dist/", "src-tauri/binaries/", "src-tauri/target/")
SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3}

EMAIL_RE = re.compile(EMAIL_PATTERN, re.IGNORECASE)
POSIX_USER_RE = re.compile(r"/(Users|home)/[\w.-]+")
WINDOWS_USER_RE = re.compile(WINDOWS_USER)
GOOGLE_DRIVE_RE = re.compile(GOOGLE_DRIVE_PREFIX + r"[^\s/\\)>\]\"']+")
BACKSLASH_ESCAPE_RE = re.compile(
    r"\\u(?![dD][89a-fA-F])(?P<character>[0-9a-fA-F]{4})|(?P<bytes>(?:\\x[0-9a-fA-F]{2})+)"
    r"|\\(?P<symbol>[!-/:-@\[-`{-~])|\\(?P<space>[nrt])"
)
MINUS_RE = re.compile(r"\u2212|[\u2010-\u2013\ufe63\uff0d](?=\d)")
SPACED_MINUS_RE = re.compile(r"\u2212\s(?=\d{1,3}(?:(?:[.\s]?\d{3})*,|(?:[,\s]?\d{3})*\.)\d\d(?![.,]?\d|\s*[%°]))")
INVISIBLE_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]|[\u00ad\u200b-\u200f\u2060\ufeff]")
MAX_ESCAPE_DEPTH = 4
SECRET_VALUE_RE = re.compile(SECRET_ASSIGNMENT_RE)


def _unescaped(match: re.Match[str]) -> str:
    if match["character"]:
        return chr(int(match["character"], 16))
    if match["bytes"]:
        return bytes.fromhex(match["bytes"].replace("\\x", "")).decode("utf-8", errors="replace")
    return match["symbol"] or match[0]


def _decoded(text: str, *, spaces: bool = False, join_minus: bool = False) -> str:
    """Return the text without escapes, terminal codes and invisible characters.

    With spaces, an escaped line break, an escaped tab and a plus sign outside an address become a space.
    With join_minus, a minus sign joins the amount that comes after one space.
    """
    for _ in range(MAX_ESCAPE_DEPTH):
        before = text
        if spaces:
            text = re.sub(r"\+(?![\w.%+-]{0,64}(?:\[bot\])?@)", " ", text)
        text = BACKSLASH_ESCAPE_RE.sub(
            lambda match: " " if spaces and match["space"] else _unescaped(match), unescape(unquote(text))
        )
        text = INVISIBLE_RE.sub("", text)
        if text == before:
            break
    text = re.sub(r"[\n\u00a0\u2000-\u200a\u202f]", " ", text)
    if join_minus:
        text = SPACED_MINUS_RE.sub("-", text)
    return normalize("NFC", MINUS_RE.sub("-", text))


def redact_text(value: str) -> str:
    redacted = EMAIL_RE.sub("<email>", value)
    redacted = GOOGLE_DRIVE_RE.sub(GOOGLE_DRIVE_PREFIX + "<account>", redacted)
    redacted = POSIX_USER_RE.sub(r"/\1/<user>", redacted)
    redacted = FOLDER_NAME_RE.sub(r"-\1-<user>", redacted)
    redacted = WINDOWS_USER_RE.sub(lambda _: r"C:\Users\<user>", redacted)
    redacted = SECRET_VALUE_RE.sub(lambda match: f"{match.group(1)}=<redacted>", redacted)
    for rule in ACCOUNT_RULES:
        redacted = rule.redact(redacted, "<account>")
    for rule in SECRET_RULES:
        redacted = rule.redact(redacted, "<token>")
    return redacted


def _safe_path(value: str | Path) -> str:
    return redact_text(_decoded(redact_text(str(value).replace(os.sep, "/"))))


def _run_git(repo: Path, args: list[str], *, input_text: str | None = None, binary: bool = False) -> str | bytes:
    process = subprocess.run(
        ["git", *args],
        cwd=repo,
        input=input_text,
        capture_output=True,
        text=not binary,
        check=False,
    )
    if process.returncode != 0:
        stderr = process.stderr if isinstance(process.stderr, str) else process.stderr.decode("utf-8", "replace")
        raise RuntimeError(f"git {' '.join(args)} failed: {redact_text(stderr.strip())}")
    return process.stdout


def repo_root(path: Path) -> Path:
    output = _run_git(path, ["rev-parse", "--show-toplevel"])
    return Path(str(output).strip()).resolve()


def _is_binary(data: bytes) -> bool:
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return True
    return b"\x00" in data


def _file_rules(path: str) -> tuple[Rule, ...]:
    return CONTENT_RULES if TEST_PATH_RE.search(path.replace("\\", "/")) else TEXT_RULES


def _content_findings(
    *,
    surface: str,
    path: str,
    data: bytes,
    object_id: str | None = None,
    rules: tuple[Rule, ...] = CONTENT_RULES,
) -> list[Finding]:
    text = data.decode("utf-8", errors="replace")
    findings: list[Finding] = []
    raw_lines = dict(enumerate(text.splitlines(), start=1))
    split_lines = {
        number: _decoded(line, spaces=True) for number, line in raw_lines.items() if re.search(r"[\\+]", line)
    }
    lines = {number: _decoded(line) for number, line in raw_lines.items()}
    joined_lines = {number: _decoded(line, join_minus=True) for number, line in raw_lines.items() if "\u2212" in line}
    versions = {*raw_lines.items(), *lines.items(), *split_lines.items(), *joined_lines.items()}
    texts = {"\n".join(version.values()) for version in (raw_lines, lines, lines | split_lines, lines | joined_lines)}
    for rule in rules:
        if rule.spans_lines:
            line_numbers = {
                version.count("\n", 0, match.start()) + 1 for version in texts for match in rule.valid_matches(version)
            }
        else:
            line_numbers = {number for number, line in versions if rule.matches(line)}
        findings.extend(
            Finding(
                surface=surface,
                severity=rule.severity,
                category=rule.name,
                path=_safe_path(path),
                source="content",
                detail=rule.description,
                line=line_number,
                object_id=object_id[:12] if object_id else None,
            )
            for line_number in sorted(line_numbers)
        )
    return findings


def _unscanned_finding(surface: str, path: str, object_id: str, *, category: str, detail: str) -> Finding:
    return Finding(
        surface=surface,
        severity="high",
        category=category,
        path=_safe_path(path),
        source="content",
        detail=detail,
        object_id=object_id[:12],
    )


def _path_findings(*, surface: str, path: str, object_id: str | None = None) -> list[Finding]:
    normalized = path.replace("\\", "/")
    basename = normalized.rsplit("/", 1)[-1]
    findings: list[Finding] = []
    for rule in (*PATH_RULES, *CONTENT_RULES):
        if rule.matches(_decoded(normalized)):
            if rule.name == "local_secret_config" and basename in ALLOWED_LOCAL_SECRET_CONFIG:
                continue
            if normalized == "data/samples/README.md" and rule.name in {
                "personal_data_dir",
                "sample_capture_or_export",
            }:
                continue
            if normalized.startswith(ICON_PREFIX) and rule.name == "financial_artifact_file":
                continue
            findings.append(
                Finding(
                    surface=surface,
                    severity=rule.severity,
                    category=rule.name,
                    path=_safe_path(path),
                    source="path",
                    detail=rule.description,
                    object_id=object_id[:12] if object_id else None,
                )
            )
    return findings


def _first_path_part(path: str) -> str:
    return path.replace("\\", "/").split("/", 1)[0]


def _is_generated_cache_path(path: str) -> bool:
    normalized = path.replace("\\", "/")
    if normalized.startswith("./"):
        normalized = normalized[2:]
    root = _first_path_part(normalized)
    return root in CONTENT_SKIP_ROOTS or any(
        normalized == prefix.rstrip("/") or normalized.startswith(prefix) for prefix in CONTENT_SKIP_PREFIXES
    )


def _should_skip_content(path: str) -> bool:
    normalized = path.replace("\\", "/")
    if normalized.startswith("./"):
        normalized = normalized[2:]
    root = _first_path_part(normalized)
    return _is_generated_cache_path(normalized) or root in SENSITIVE_BINARY_ROOTS


def _head_entries(repo: Path) -> list[tuple[str, str, int]]:
    output = _run_git(repo, ["ls-tree", "-r", "-z", "--full-tree", "HEAD"], binary=True)
    entries: list[tuple[str, str, int]] = []
    for raw_record in bytes(output).split(b"\x00"):
        if not raw_record:
            continue
        metadata, raw_path = raw_record.split(b"\t", 1)
        mode, obj_type, oid = metadata.decode("ascii").split()
        if obj_type != "blob":
            continue
        size_output = _run_git(repo, ["cat-file", "-s", oid])
        entries.append((oid, raw_path.decode("utf-8", "replace"), int(str(size_output).strip())))
        _ = mode
    return entries


def _index_entries(repo: Path) -> list[tuple[str, str, int]]:
    output = _run_git(repo, ["ls-files", "--stage", "-z"], binary=True)
    entries: list[tuple[str, str, int]] = []
    for raw_record in bytes(output).split(b"\x00"):
        if not raw_record:
            continue
        metadata, raw_path = raw_record.split(b"\t", 1)
        mode, oid, _stage = metadata.decode("ascii").split()
        if mode == "160000":
            continue
        size_output = _run_git(repo, ["cat-file", "-s", oid])
        entries.append((oid, raw_path.decode("utf-8", "replace"), int(str(size_output).strip())))
    return entries


def _history_entries(repo: Path, revisions: list[str]) -> tuple[list[tuple[str, str, int]], list[tuple[str, str, int]]]:
    paths_by_oid: dict[str, str] = {}
    output = _run_git(repo, ["rev-list", "--objects", *revisions])
    for record in str(output).splitlines():
        oid, _, path = record.partition(" ")
        paths_by_oid.setdefault(oid, path)

    blobs: list[tuple[str, str, int]] = []
    metadata: list[tuple[str, str, int]] = []
    if not paths_by_oid:
        return blobs, metadata

    batch = _run_git(
        repo,
        ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
        input_text="\n".join(paths_by_oid) + "\n",
    )
    for line in str(batch).splitlines():
        oid, obj_type, raw_size = line.split()
        if obj_type == "blob":
            blobs.append((oid, paths_by_oid[oid] or "<no-path>", int(raw_size)))
        elif obj_type in METADATA_TYPES:
            metadata.append((oid, f"<{obj_type}-metadata>", int(raw_size)))
    return blobs, metadata


def _iter_object_bytes(
    repo: Path,
    candidates: list[tuple[str, str, int]],
    *,
    expected_types: frozenset[str],
) -> Iterable[tuple[str, str, bytes]]:
    if not candidates:
        return

    payload = ("".join(f"{oid}\n" for oid, _, _ in candidates)).encode("ascii")
    process = subprocess.run(
        ["git", "cat-file", "--batch"],
        cwd=repo,
        input=payload,
        capture_output=True,
        check=False,
    )
    if process.returncode != 0:
        raise RuntimeError(
            f"git cat-file --batch failed: {redact_text(process.stderr.decode('utf-8', 'replace').strip())}"
        )

    offset = 0
    stdout = process.stdout
    for expected_oid, path, _size in candidates:
        header_end = stdout.find(b"\n", offset)
        if header_end == -1:
            raise RuntimeError(f"git cat-file --batch ended before blob {expected_oid[:12]}")
        header = stdout[offset:header_end].decode("ascii", errors="replace").strip()
        offset = header_end + 1
        parts = header.split()
        if len(parts) != 3:
            raise RuntimeError(f"git cat-file --batch returned malformed header: {redact_text(header)}")
        oid, obj_type, raw_size = parts
        size = int(raw_size)
        data = stdout[offset : offset + size]
        offset += size
        if offset < len(stdout) and stdout[offset : offset + 1] == b"\n":
            offset += 1
        if obj_type not in expected_types:
            raise RuntimeError(
                f"git cat-file --batch returned {obj_type!r} for {expected_oid[:12]}, "
                f"expected {' or '.join(sorted(expected_types))}"
            )
        yield oid, path, data


def _iter_blob_bytes(repo: Path, candidates: list[tuple[str, str, int]]) -> Iterable[tuple[str, str, bytes]]:
    yield from _iter_object_bytes(repo, candidates, expected_types=frozenset({"blob"}))


def _scan_git_blobs(
    *,
    repo: Path,
    surface: str,
    entries: Iterable[tuple[str, str, int]],
    max_bytes: int,
) -> tuple[list[Finding], ScanStats]:
    findings: list[Finding] = []
    files_seen = 0
    files_scanned = 0
    files_skipped = 0
    bytes_scanned = 0
    seen_blobs: set[str] = set()
    content_candidates: list[tuple[str, str, int]] = []

    for oid, path, size in entries:
        files_seen += 1
        findings.extend(_path_findings(surface=surface, path=path, object_id=oid))
        if size > max_bytes:
            findings.append(
                _unscanned_finding(
                    surface,
                    path,
                    oid,
                    category="unscanned_large_object",
                    detail="Object above the size limit, so its content was not scanned",
                )
            )
        if oid in seen_blobs or size > max_bytes:
            files_skipped += 1
            continue
        seen_blobs.add(oid)
        content_candidates.append((oid, path, size))

    for oid, path, data in _iter_blob_bytes(repo, content_candidates):
        if _is_binary(data):
            files_skipped += 1
            if oid not in REVIEWED_BINARY_BLOBS:
                findings.append(
                    _unscanned_finding(
                        surface,
                        path,
                        oid,
                        category="unscanned_binary_file",
                        detail="File that is not UTF-8 text, so its content was not scanned",
                    )
                )
            continue
        files_scanned += 1
        bytes_scanned += len(data)
        findings.extend(
            _content_findings(surface=surface, path=path, data=data, object_id=oid, rules=_file_rules(path))
        )

    return findings, ScanStats(surface, files_seen, files_scanned, files_skipped, bytes_scanned)


def _scan_git_metadata(
    *,
    repo: Path,
    entries: Iterable[tuple[str, str, int]],
    max_bytes: int,
) -> tuple[list[Finding], ScanStats]:
    findings: list[Finding] = []
    candidates: list[tuple[str, str, int]] = []
    files_seen = 0
    files_skipped = 0

    for oid, path, size in entries:
        files_seen += 1
        if size > max_bytes:
            findings.append(
                _unscanned_finding(
                    "history-metadata",
                    path,
                    oid,
                    category="unscanned_large_object",
                    detail="Object above the size limit, so its content was not scanned",
                )
            )
            files_skipped += 1
            continue
        candidates.append((oid, path, size))

    files_scanned = 0
    bytes_scanned = 0
    for oid, path, data in _iter_object_bytes(repo, candidates, expected_types=METADATA_TYPES):
        files_scanned += 1
        bytes_scanned += len(data)
        findings.extend(
            _content_findings(surface="history-metadata", path=path, data=data, object_id=oid, rules=IDENTITY_RULES)
        )

    return findings, ScanStats(
        "history-metadata",
        files_seen,
        files_scanned,
        files_skipped,
        bytes_scanned,
    )


def _working_tree_paths(repo: Path, args: list[str]) -> list[str]:
    output = _run_git(repo, args, binary=True)
    return sorted(path.decode("utf-8", "replace") for path in bytes(output).split(b"\x00") if path)


def _scan_working_tree_files(
    *,
    repo: Path,
    surface: str,
    paths: Iterable[str],
    max_bytes: int,
) -> tuple[list[Finding], ScanStats]:
    findings: list[Finding] = []
    files_seen = 0
    files_scanned = 0
    files_skipped = 0
    bytes_scanned = 0

    repo_abs = os.path.abspath(repo)
    for rel_path in paths:
        files_seen += 1
        if surface == "ignored" and _is_generated_cache_path(rel_path):
            files_skipped += 1
            continue
        findings.extend(_path_findings(surface=surface, path=rel_path))
        candidate = repo / rel_path
        candidate_abs = os.path.abspath(candidate)
        if os.path.commonpath([repo_abs, candidate_abs]) != repo_abs:
            findings.append(
                Finding(
                    surface=surface,
                    severity="critical",
                    category="path_escape",
                    path=_safe_path(rel_path),
                    source="path",
                    detail="Working-tree path resolved outside the repository root",
                )
            )
            files_skipped += 1
            continue

        try:
            mode = candidate.stat(follow_symlinks=False).st_mode
        except FileNotFoundError:
            files_skipped += 1
            continue

        if stat.S_ISLNK(mode):
            findings.append(
                Finding(
                    surface=surface,
                    severity="high",
                    category="symlink",
                    path=_safe_path(rel_path),
                    source="path",
                    detail="Symlink inventoried without following its target",
                )
            )
            files_skipped += 1
            continue
        if (
            not stat.S_ISREG(mode)
            or candidate.stat(follow_symlinks=False).st_size > max_bytes
            or _should_skip_content(rel_path)
        ):
            files_skipped += 1
            continue

        with candidate.open("rb") as handle:
            data = handle.read(max_bytes + 1)
        if len(data) > max_bytes or _is_binary(data):
            files_skipped += 1
            continue
        files_scanned += 1
        bytes_scanned += len(data)
        findings.extend(_content_findings(surface=surface, path=rel_path, data=data, rules=_file_rules(rel_path)))

    return findings, ScanStats(surface, files_seen, files_scanned, files_skipped, bytes_scanned)


def _finding_key(finding: Finding) -> tuple[str, str, str, str, int | None, str | None]:
    return (
        finding.surface,
        finding.category,
        finding.path,
        finding.source,
        finding.line,
        finding.object_id,
    )


def _dedupe_findings(findings: Iterable[Finding]) -> list[Finding]:
    deduped: dict[tuple[str, str, str, str, int | None, str | None], Finding] = {}
    for finding in findings:
        deduped.setdefault(_finding_key(finding), finding)
    return sorted(
        deduped.values(),
        key=lambda item: (
            SEVERITY_ORDER.get(item.severity, 99),
            item.surface,
            item.category,
            item.path,
            item.line or 0,
            item.object_id or "",
        ),
    )


def _changed_paths(repo: Path, revisions: list[str]) -> set[str]:
    """Return each path that a selected commit adds or changes. ``rev-list --objects`` gives one path per blob."""
    output = _run_git(
        repo, ["log", "-m", "--root", "--format=", "--name-only", "--no-renames", "--diff-filter=d", "-z", *revisions]
    )
    return {path for path in str(output).split("\0") if path.strip()}


def _scan_history(root: Path, revisions: list[str], max_bytes: int) -> tuple[list[Finding], list[ScanStats]]:
    blobs, metadata = _history_entries(root, revisions)
    blob_findings, blob_stats = _scan_git_blobs(repo=root, surface="history", entries=blobs, max_bytes=max_bytes)
    metadata_findings, metadata_stats = _scan_git_metadata(repo=root, entries=metadata, max_bytes=max_bytes)
    path_findings = [
        finding
        for path in _changed_paths(root, revisions) - {path for _, path, _ in blobs}
        for finding in _path_findings(surface="history", path=path)
    ]
    return [*blob_findings, *metadata_findings, *path_findings], [blob_stats, metadata_stats]


def audit_commits(repo: Path, revisions: list[str], *, max_bytes: int = MAX_DEFAULT_BYTES) -> dict:
    """Audit only the objects that ``git rev-list --objects`` selects for the revisions."""
    root = repo_root(repo)
    findings, stats = _scan_history(root, revisions, max_bytes)
    return _build_report(
        root, findings, stats, history_scope="selected commits, tags and their blobs", max_bytes=max_bytes
    )


def audit_text(repo: Path, text: bytes) -> dict:
    """Audit one text, such as the title and the body of a pull request."""
    findings = _content_findings(surface="text", path="<stdin>", data=text, rules=TEXT_RULES)
    return _build_report(repo_root(repo), findings, [], history_scope="disabled", max_bytes=len(text))


def audit_staged(repo: Path, *, max_bytes: int = MAX_DEFAULT_BYTES) -> dict:
    """Audit the index and the identities that the next commit gets."""
    root = repo_root(repo)
    findings, index_stats = _scan_git_blobs(
        repo=root, surface="index", entries=_index_entries(root), max_bytes=max_bytes
    )
    for variable in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
        identity = b"author " + bytes(_run_git(root, ["var", variable], binary=True))
        findings.extend(
            _content_findings(surface="identity", path=f"<{variable}>", data=identity, rules=IDENTITY_RULES)
        )
    return _build_report(root, findings, [index_stats], history_scope="disabled", max_bytes=max_bytes)


def audit_repository(
    repo: Path,
    *,
    include_history: bool = True,
    max_bytes: int = MAX_DEFAULT_BYTES,
) -> dict:
    root = repo_root(repo)
    findings: list[Finding] = []
    stats: list[ScanStats] = []

    head_findings, head_stats = _scan_git_blobs(
        repo=root,
        surface="HEAD",
        entries=_head_entries(root),
        max_bytes=max_bytes,
    )
    findings.extend(head_findings)
    stats.append(head_stats)

    index_findings, index_stats = _scan_git_blobs(
        repo=root,
        surface="index",
        entries=_index_entries(root),
        max_bytes=max_bytes,
    )
    findings.extend(index_findings)
    stats.append(index_stats)

    untracked_paths = _working_tree_paths(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    untracked_findings, untracked_stats = _scan_working_tree_files(
        repo=root,
        surface="untracked",
        paths=untracked_paths,
        max_bytes=max_bytes,
    )
    findings.extend(untracked_findings)
    stats.append(untracked_stats)

    modified_paths = _working_tree_paths(
        root,
        ["diff", "--name-only", "--diff-filter=ACMRTUXB", "-z", "HEAD", "--"],
    )
    worktree_findings, worktree_stats = _scan_working_tree_files(
        repo=root,
        surface="worktree",
        paths=modified_paths,
        max_bytes=max_bytes,
    )
    findings.extend(worktree_findings)
    stats.append(worktree_stats)

    ignored_paths = _working_tree_paths(root, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])
    ignored_findings, ignored_stats = _scan_working_tree_files(
        repo=root,
        surface="ignored",
        paths=ignored_paths,
        max_bytes=max_bytes,
    )
    findings.extend(ignored_findings)
    stats.append(ignored_stats)

    if include_history:
        history_findings, history_stats = _scan_history(root, ["--all"], max_bytes)
        findings.extend(history_findings)
        stats.extend(history_stats)

    return _build_report(
        root,
        findings,
        stats,
        history_scope=(
            "all reachable blobs, commits and annotated tags via git rev-list --objects --all"
            if include_history
            else "disabled"
        ),
        max_bytes=max_bytes,
    )


def _build_report(
    root: Path, findings: list[Finding], stats: list[ScanStats], *, history_scope: str, max_bytes: int
) -> dict:
    deduped = _dedupe_findings(findings)
    inventory = [finding for finding in deduped if finding.category in INVENTORY_CATEGORIES]
    actionable = [finding for finding in deduped if finding.category not in INVENTORY_CATEGORIES]
    by_surface = Counter(finding.surface for finding in actionable)
    by_category = Counter(finding.category for finding in actionable)
    by_severity = Counter(finding.severity for finding in actionable)
    inventory_by_category = Counter(finding.category for finding in inventory)

    head = str(_run_git(root, ["rev-parse", "--short=12", "HEAD"])).strip()
    return {
        "generated_at_utc": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "repository": _safe_path(root),
        "head": head,
        "policy": {
            "redaction": "Reports category, severity, location, and object id only; matched values and line text are omitted.",
            "max_bytes_per_file": max_bytes,
            "history_scope": history_scope,
            "symlink_policy": "symlink targets are inventoried but never followed",
        },
        "stats": [asdict(item) for item in stats],
        "summary": {
            "total_findings": len(actionable),
            "inventory_entries": len(inventory),
            "by_surface": dict(sorted(by_surface.items())),
            "by_severity": dict(sorted(by_severity.items(), key=lambda item: SEVERITY_ORDER.get(item[0], 99))),
            "by_category": dict(sorted(by_category.items())),
            "inventory_by_category": dict(sorted(inventory_by_category.items())),
        },
        "findings": [asdict(finding) | {"location": finding.location} for finding in actionable],
        "inventory": [asdict(finding) | {"location": finding.location} for finding in inventory],
    }


def _stable_report_id(report: dict) -> str:
    payload = json.dumps(
        {
            "head": report["head"],
            "summary": report["summary"],
            "findings": [
                {
                    "surface": finding["surface"],
                    "category": finding["category"],
                    "location": finding["location"],
                    "object_id": finding["object_id"],
                }
                for finding in report["findings"]
            ],
            "inventory": [
                {
                    "surface": entry["surface"],
                    "category": entry["category"],
                    "location": entry["location"],
                }
                for entry in report["inventory"]
            ],
        },
        sort_keys=True,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:16]


def render_markdown(report: dict, *, max_samples: int = MAX_DEFAULT_SAMPLES) -> str:
    if report["policy"]["history_scope"] == "disabled":
        history_coverage = "- `history`: disabled for this run."
    else:
        history_coverage = (
            f"- `history`: {report['policy']['history_scope']}.\n"
            "- `history-metadata`: identities, signatures and messages of those commits and annotated tags."
        )

    lines = [
        "# Meridian Privacy Audit Report",
        "",
        f"- Generated: `{report['generated_at_utc']}`",
        f"- Repository: `{report['repository']}`",
        f"- HEAD: `{report['head']}`",
        f"- Report id: `{_stable_report_id(report)}`",
        "",
        "## Result",
        "",
        f"- Total findings: `{report['summary']['total_findings']}`",
        f"- Generated/cache inventory entries: `{report['summary']['inventory_entries']}`",
    ]

    for severity, count in report["summary"]["by_severity"].items():
        lines.append(f"- {severity.title()} findings: `{count}`")

    lines.extend(
        [
            "",
            "## Commands",
            "",
            "- Markdown: `python tools/privacy_audit.py --repo . --format markdown`",
            "- JSON: `python tools/privacy_audit.py --repo . --format json`",
            "- CI-style failure on any finding: `python tools/privacy_audit.py --repo . --fail-on findings`",
            "",
            "## Coverage",
            "",
            "- `HEAD`: tracked blobs from `git ls-tree -r HEAD`.",
            "- `index`: staged blobs from `git ls-files --stage`.",
            "- `untracked`: files from `git ls-files --others --exclude-standard`.",
            "- `worktree`: modified tracked files from `git diff HEAD`.",
            "- `ignored`: files from `git ls-files --others --ignored --exclude-standard`.",
            history_coverage,
            "- Symlinks are inventoried and never followed.",
            "- Generated dependency/cache directories and browser profiles are path-inventoried; their contents are not printed.",
            "",
            "## Scan Stats",
            "",
            "| Surface | Files seen | Files scanned | Files skipped | Bytes scanned |",
            "| --- | ---: | ---: | ---: | ---: |",
        ]
    )

    for stat_row in report["stats"]:
        lines.append(
            f"| {stat_row['surface']} | {stat_row['files_seen']} | {stat_row['files_scanned']} | "
            f"{stat_row['files_skipped']} | {stat_row['bytes_scanned']} |"
        )

    lines.extend(
        [
            "",
            "## Findings By Category",
            "",
            "| Category | Count |",
            "| --- | ---: |",
        ]
    )
    for category, count in report["summary"]["by_category"].items():
        lines.append(f"| `{category}` | {count} |")

    lines.extend(
        [
            "",
            "## Non-actionable Inventory",
            "",
            "Generated dependency, build, and cache paths are counted without content scanning and do not fail the gate.",
            "",
            "| Category | Count |",
            "| --- | ---: |",
        ]
    )
    for category, count in report["summary"]["inventory_by_category"].items():
        lines.append(f"| `{category}` | {count} |")

    lines.extend(
        [
            "",
            "## Sample Findings",
            "",
            "Samples intentionally omit matched values and source excerpts.",
            "",
            "| Surface | Severity | Category | Location | Source | Object | Detail |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
    )
    for finding in report["findings"][:max_samples]:
        object_id = finding["object_id"] or ""
        lines.append(
            f"| {finding['surface']} | {finding['severity']} | `{finding['category']}` | "
            f"`{finding['location']}` | {finding['source']} | `{object_id}` | {finding['detail']} |"
        )

    if len(report["findings"]) > max_samples:
        lines.append(
            f"| ... | ... | ... | `{len(report['findings']) - max_samples} additional findings omitted` | ... | ... | ... |"
        )

    lines.extend(
        [
            "",
            "## Output Safety",
            "",
            "This report is safe to commit because it does not include matched secrets, email addresses, personal paths, or line excerpts. Use the locations above to inspect and remediate locally.",
            "",
            "## Remediation Workflow",
            "",
            "1. Fix current `HEAD` findings first so new clones are safe.",
            "2. Remove or relocate ignored/untracked sensitive files before sharing archives or screenshots of the worktree.",
            "3. For history findings, rotate any confirmed credentials before rewriting history.",
            "4. Coordinate any history rewrite with remotes, forks, PR refs, local clones, and caches before force-updating shared refs.",
        ]
    )
    return "\n".join(lines) + "\n"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".", help="Repository path to audit")
    parser.add_argument("--format", choices=("markdown", "json"), default="markdown")
    parser.add_argument("--output", help="Optional output file. Defaults to stdout.")
    parser.add_argument("--max-bytes", type=int, default=MAX_DEFAULT_BYTES, help="Maximum bytes scanned per file/blob")
    parser.add_argument(
        "--max-samples", type=int, default=MAX_DEFAULT_SAMPLES, help="Maximum findings shown in Markdown"
    )
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--no-history", action="store_true", help="Skip complete git history scan")
    scope.add_argument("--staged", action="store_true", help="Audit only the index and the next commit identities")
    scope.add_argument("--text", action="store_true", help="Audit only the text on standard input")
    scope.add_argument(
        "--commits", metavar="REVISIONS", help="Audit only these git rev-list revisions, space-separated"
    )
    parser.add_argument("--fail-on", choices=("never", "findings"), default="never")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    repo = Path(args.repo)
    if args.staged:
        report = audit_staged(repo, max_bytes=args.max_bytes)
    elif args.text:
        report = audit_text(repo, sys.stdin.buffer.read())
    elif args.commits:
        report = audit_commits(repo, args.commits.split(), max_bytes=args.max_bytes)
    else:
        report = audit_repository(repo, include_history=not args.no_history, max_bytes=args.max_bytes)
    if args.format == "json":
        rendered = json.dumps(report, indent=2, sort_keys=True) + "\n"
    else:
        rendered = render_markdown(report, max_samples=args.max_samples)

    if args.output:
        Path(args.output).write_text(rendered, encoding="utf-8")
    else:
        sys.stdout.write(rendered)

    if args.fail_on == "findings" and report["summary"]["total_findings"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
