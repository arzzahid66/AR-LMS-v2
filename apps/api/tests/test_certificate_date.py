"""Certificate {date} follows the school default language at issue time.

Regression guard: the placeholder used to be `strftime("%d %B %Y")`, so an
Urdu-default school's printed certificate carried an English month inside
its own wording, baked into the issued snapshot. English keeps the exact
original shape; Urdu month names keep Latin digits (the app-wide rule);
Roman month names are the plain spellings Roman-Urdu readers use.
"""

from datetime import date
from pathlib import Path

from app.modules.certificates.common import certificate_date

APP = Path(__file__).resolve().parents[1] / "app"


def test_english_shape_is_unchanged() -> None:
    assert certificate_date(date(2027, 1, 5), "en") == "05 January 2027"
    assert certificate_date(date(2026, 12, 31), "en") == "31 December 2026"


def test_urdu_month_latin_digits() -> None:
    assert certificate_date(date(2027, 1, 5), "ur") == "5 جنوری 2027"
    assert certificate_date(date(2026, 12, 31), "ur") == "31 دسمبر 2026"


def test_roman_and_unknown_locale() -> None:
    assert certificate_date(date(2027, 1, 5), "roman") == "05 January 2027"
    assert certificate_date(date(2027, 1, 5), None) == "05 January 2027"
    assert certificate_date(date(2027, 1, 5), "xx") == "05 January 2027"


def test_issue_reads_school_default_locale() -> None:
    src = (APP / "modules/certificates/office.py").read_text(encoding="utf-8")
    assert "default_locale" in src
    assert "certificate_date(issued_on, student.default_locale)" in src
    assert "strftime" not in src
