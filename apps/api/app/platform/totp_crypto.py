"""TOTP secret encryption at rest (AES-256-GCM), fail-safe by design.

Stored format: ``enc:v1:<base64url(nonce || ciphertext+tag)>`` in the existing
``super_admins.totp_secret`` column; anything without the prefix is a legacy
plaintext base32 secret and keeps working exactly as before.

The key comes from ``TOTP_ENCRYPTION_KEY`` (32 bytes, base64 or hex; generate with
``openssl rand -base64 32``). ``TOTP_ENCRYPTION_KEY_OLD`` may hold the previous key
during rotation: it is DECRYPT-ONLY. New secrets are encrypted only with a valid
current key - never with the old one - so removing ``_OLD`` after rotation can
never strand a secret that was written under it. Decryption tries the current
key, then the old one, and the next successful login re-encrypts with the
current key. Old-only (or a malformed current key beside a valid old one) means
encryption is OFF for new secrets (legacy plaintext, CLI warns) while existing
old-key ciphertext still decrypts.

FAIL-SAFE RULES (the owner must never be locked out by this feature):
- Key unset or malformed => encryption is simply off: legacy plaintext secrets log
  in as before, new secrets are stored plaintext (CLI warns), nothing breaks.
- Encrypted row but key unset/wrong/corrupt => ``resolve`` returns None and the
  login fails with the same generic error as a wrong code, WITHOUT counting toward
  the lockout. Setting the correct key restores login; no data is lost.
- Secrets and keys are never logged.
"""

import base64
import binascii
import logging
import os
import secrets

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

logger = logging.getLogger("app.platform.totp_crypto")

PREFIX = "enc:v1:"
_KEY_BYTES = 32
_NONCE_BYTES = 12
_warned_bad_keys: set[str] = set()


def _parse_key(raw: str) -> bytes | None:
    raw = raw.strip()
    if not raw:
        return None
    if len(raw) == _KEY_BYTES * 2:  # hex
        try:
            key = bytes.fromhex(raw)
        except ValueError:
            key = b""
        if len(key) == _KEY_BYTES:
            return key
    padded = raw + "=" * (-len(raw) % 4)
    for altchars in (None, b"-_"):
        try:
            key = base64.b64decode(padded, altchars=altchars, validate=False)
        except (binascii.Error, ValueError):
            continue
        if len(key) == _KEY_BYTES:
            return key
    return None


def _key_from_env(name: str) -> bytes | None:
    """One parsed key from the environment; malformed values warn once and count as unset."""
    raw = os.environ.get(name, "")
    if not raw.strip():
        return None
    key = _parse_key(raw)
    if key is None and name not in _warned_bad_keys:
        _warned_bad_keys.add(name)
        logger.warning(
            "%s is set but is not 32 bytes in base64 or hex; it is ignored "
            "(logins with legacy plaintext are unaffected)",
            name,
        )
    return key


def _current_key() -> bytes | None:
    """The only key new secrets may be encrypted with."""
    return _key_from_env("TOTP_ENCRYPTION_KEY")


def _decrypt_keys() -> list[bytes]:
    """[current?, old?] for decryption only; the old key never encrypts."""
    keys: list[bytes] = []
    for name in ("TOTP_ENCRYPTION_KEY", "TOTP_ENCRYPTION_KEY_OLD"):
        key = _key_from_env(name)
        if key is not None and key not in keys:
            keys.append(key)
    return keys


def encryption_enabled() -> bool:
    """True only when a valid CURRENT key is configured (OLD alone does not count)."""
    return _current_key() is not None


def is_encrypted(stored: str) -> bool:
    return stored.startswith(PREFIX)


def encrypt_secret(plaintext: str) -> str | None:
    """Encrypted stored form, or None when no usable key is configured (caller then
    stores plaintext, the pre-existing behaviour)."""
    key = _current_key()
    if key is None:
        return None
    nonce = secrets.token_bytes(_NONCE_BYTES)
    ciphertext = AESGCM(key).encrypt(nonce, plaintext.encode(), PREFIX.encode())
    return PREFIX + base64.urlsafe_b64encode(nonce + ciphertext).decode().rstrip("=")


def store_form(plaintext: str) -> tuple[str, bool]:
    """(value to store, encrypted?) - encrypted when a key is set, else plaintext."""
    encrypted = encrypt_secret(plaintext)
    return (encrypted, True) if encrypted is not None else (plaintext, False)


def resolve_secret(stored: str) -> str | None:
    """The plaintext TOTP secret for a stored value.

    Legacy plaintext is returned as-is. Encrypted values need a configured key
    (current or old); None means "cannot decrypt" - the caller must fail generic
    and must not count it toward any lockout.
    """
    if not is_encrypted(stored):
        return stored
    payload = stored[len(PREFIX) :]
    try:
        blob = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
    except (binascii.Error, ValueError):
        return None
    if len(blob) <= _NONCE_BYTES:
        return None
    nonce, ciphertext = blob[:_NONCE_BYTES], blob[_NONCE_BYTES:]
    for key in _decrypt_keys():
        try:
            return AESGCM(key).decrypt(nonce, ciphertext, PREFIX.encode()).decode()
        except (InvalidTag, UnicodeDecodeError):
            continue
    return None


def needs_migration(stored: str) -> bool:
    """True when a successful login should re-store this secret encrypted: it is
    legacy plaintext, or encrypted under the old rotation key, and a valid
    CURRENT key is configured. Without one (unset/malformed, old-only) nothing
    is re-stored: encrypting under OLD would strand the secret when OLD is
    removed at the end of rotation."""
    current = _current_key()
    if current is None:
        return False
    if not is_encrypted(stored):
        return True
    payload = stored[len(PREFIX) :]
    try:
        blob = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
        AESGCM(current).decrypt(blob[:_NONCE_BYTES], blob[_NONCE_BYTES:], PREFIX.encode())
        return False
    except (binascii.Error, ValueError, InvalidTag, UnicodeDecodeError):
        return resolve_secret(stored) is not None
