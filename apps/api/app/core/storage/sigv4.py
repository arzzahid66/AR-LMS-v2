"""AWS Signature Version 4 signing (stdlib only), as R2's S3 API requires.

Header signing only, for server-to-server put/get/delete: endpoints
proxy bytes, so no signed URL for a payment proof ever reaches a
browser, log or history.
Region is `auto` for Cloudflare R2; service is `s3`.
"""

import hashlib
import hmac
from datetime import UTC, datetime
from urllib.parse import quote

ALGORITHM = "AWS4-HMAC-SHA256"
REGION = "auto"
SERVICE = "s3"


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hmac(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode(), hashlib.sha256).digest()


def _signing_key(secret: str, date_stamp: str) -> bytes:
    key = _hmac(f"AWS4{secret}".encode(), date_stamp)
    key = _hmac(key, REGION)
    key = _hmac(key, SERVICE)
    return _hmac(key, "aws4_request")


def canonical_uri(path: str) -> str:
    """URI-encode each segment; slashes stay (S3 keys keep their folders)."""
    return "/".join(quote(segment, safe="-_.~") for segment in path.split("/"))


def _canonical_query(params: dict[str, str]) -> str:
    return "&".join(
        f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in sorted(params.items())
    )


def _signature(
    *,
    secret: str,
    method: str,
    path: str,
    query: dict[str, str],
    headers: dict[str, str],
    payload_hash: str,
    amz_date: str,
) -> tuple[str, str]:
    """Returns (signature, signed_headers). Header names must be lowercase."""
    signed_headers = ";".join(sorted(headers))
    canonical_headers = "".join(f"{name}:{headers[name].strip()}\n" for name in sorted(headers))
    canonical_request = "\n".join(
        [
            method,
            canonical_uri(path),
            _canonical_query(query),
            canonical_headers,
            signed_headers,
            payload_hash,
        ]
    )
    date_stamp = amz_date[:8]
    scope = f"{date_stamp}/{REGION}/{SERVICE}/aws4_request"
    string_to_sign = "\n".join(
        [ALGORITHM, amz_date, scope, _sha256_hex(canonical_request.encode())]
    )
    signature = hmac.new(
        _signing_key(secret, date_stamp), string_to_sign.encode(), hashlib.sha256
    ).hexdigest()
    return signature, signed_headers


def sign_headers(
    *,
    access_key: str,
    secret: str,
    method: str,
    host: str,
    path: str,
    payload: bytes,
    content_type: str | None = None,
    now: datetime | None = None,
) -> dict[str, str]:
    """Headers for one signed request (Authorization + x-amz-*)."""
    amz_date = (now or datetime.now(UTC)).strftime("%Y%m%dT%H%M%SZ")
    payload_hash = _sha256_hex(payload)
    headers = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if content_type:
        headers["content-type"] = content_type
    signature, signed_headers = _signature(
        secret=secret,
        method=method,
        path=path,
        query={},
        headers=headers,
        payload_hash=payload_hash,
        amz_date=amz_date,
    )
    scope = f"{amz_date[:8]}/{REGION}/{SERVICE}/aws4_request"
    return {
        "Authorization": (
            f"{ALGORITHM} Credential={access_key}/{scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        ),
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
        **({"Content-Type": content_type} if content_type else {}),
    }
