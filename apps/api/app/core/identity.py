"""A phone number or CNIC in one comparable form (digits only). "" means no usable value
and must never match anything. Compared inside one school only (RULES R1.6)."""

import unicodedata


def phone_key(value: str | None) -> str:
    """Digits only; +92 / 0092 / 92 become the leading 0."""
    digits = "".join(str(unicodedata.digit(c)) for c in value or "" if c.isdigit())
    for prefix in ("0092", "92"):
        if digits.startswith(prefix) and len(digits) == len(prefix) + 10:
            return "0" + digits[len(prefix) :]
    return digits


def mask_tail(value: str | None, keep: int) -> str | None:
    """Replace every letter/digit except the last `keep` with `*` (dashes stay).

    The view-only masking shape for contact details (guardian/staff/student/
    user records use their own copies; new callers use this one)."""
    if not value:
        return value
    total = sum(ch.isalnum() for ch in value)
    seen = 0
    out = []
    for ch in value:
        if ch.isalnum():
            seen += 1
            out.append(ch if seen > total - keep else "*")
        else:
            out.append(ch)
    return "".join(out)


def cnic_key(value: str | None) -> str:
    digits = "".join(str(unicodedata.digit(c)) for c in value or "" if c.isdigit())
    return digits if len(digits) == 13 and len(set(digits)) > 1 else ""
