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


def login_phone_key(value: str | None) -> str:
    """The canonical phone a login identifier names, or "" if it names none.

    Stricter than phone_key: the whole value must be one bare number (digits,
    spaces, dashes, parentheses, one leading +), in a Pakistani format
    (+92 / 0092 / 92 / leading 0), canonicalising to 0 + 9-10 digits (mobile
    or landline). Placeholders many records share (03000000000) name nobody.
    The SQL twin is login_phone_key(text) (migration 0074), which applies the
    same rules to stored staff/guardian/user phone values; keep them in step.
    """
    text = (value or "").strip()
    if not text or any(not (c.isdigit() or c in "+().- ") for c in text):
        return ""
    digits = "".join(str(unicodedata.digit(c)) for c in text if c.isdigit())
    if "+" in text[1:] or (text.startswith("+") and not digits.startswith("92")):
        return ""
    key = phone_key(text)
    # Placeholder: one repeated digit after the prefix (03000000000, 03333333333).
    if len(key) not in (10, 11) or not key.startswith("0") or len(set(key[4:])) == 1:
        return ""
    return key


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
