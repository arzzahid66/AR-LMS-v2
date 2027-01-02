"""Minimal S3-compatible client for Cloudflare R2 over httpx.

Path-style addressing: `{endpoint}/{bucket}/{key}` where the endpoint is
`https://<account_id>.r2.cloudflarestorage.com`. If the configured
endpoint already ends with the bucket name it is not repeated, so both
forms the Cloudflare dashboard shows work. Only the three operations the
app needs; errors carry the HTTP status only — never credentials, never
the response body (which can echo request details).
"""

import hashlib
import logging
from urllib.parse import urlsplit

import httpx

from app.core.storage.sigv4 import canonical_uri, sign_headers

log = logging.getLogger(__name__)

_TIMEOUT = httpx.Timeout(20.0, connect=5.0)


class StorageError(RuntimeError):
    """Object storage failed; the message is safe to log (no secrets)."""


class R2Storage:
    def __init__(
        self,
        *,
        account_id: str,
        endpoint: str,
        bucket: str,
        access_key_id: str,
        secret_access_key: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        raw = endpoint.strip().rstrip("/")
        if "://" not in raw:
            raw = f"https://{raw}"
        parts = urlsplit(raw)
        # The access key must only ever be signed for this account's R2
        # host: a typo'd or hostile endpoint must not receive signed
        # requests (SSRF / credential-oracle guard).
        expected_host = f"{account_id.strip().lower()}.r2.cloudflarestorage.com"
        try:
            port = parts.port
        except ValueError:
            port = -1
        if (
            parts.scheme != "https"
            or (parts.hostname or "").lower() != expected_host
            or parts.username
            or parts.password
            or port is not None
            or parts.query
            or parts.fragment
            or parts.path.rstrip("/") not in ("", f"/{bucket}")
        ):
            raise StorageError("R2_ENDPOINT does not match R2_ACCOUNT_ID")
        base_path = f"/{bucket}"
        self._scheme = parts.scheme
        self._host = expected_host
        self._base_path = base_path
        self._bucket = bucket
        self._access_key = access_key_id
        self._secret = secret_access_key
        self._transport = transport

    def _path(self, key: str) -> str:
        return f"{self._base_path}/{key}"

    def _url(self, key: str) -> str:
        return f"{self._scheme}://{self._host}{canonical_uri(self._path(key))}"

    async def _request(
        self, method: str, key: str, payload: bytes = b"", content_type: str | None = None
    ) -> httpx.Response:
        headers = sign_headers(
            access_key=self._access_key,
            secret=self._secret,
            method=method,
            host=self._host,
            path=self._path(key),
            payload=payload,
            content_type=content_type,
        )
        try:
            async with httpx.AsyncClient(timeout=_TIMEOUT, transport=self._transport) as client:
                return await client.request(
                    method, self._url(key), content=payload or None, headers=headers
                )
        except httpx.HTTPError as exc:
            raise StorageError(f"object storage {method} failed: {type(exc).__name__}") from None

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        response = await self._request("PUT", key, data, content_type)
        if response.status_code not in (200, 201):
            raise StorageError(f"object storage PUT failed with status {response.status_code}")

    async def get(self, key: str, *, max_bytes: int, expected_sha256: str) -> bytes:
        """Streamed fetch with a hard cap: an oversized or corrupt object
        is refused without ever holding more than max_bytes in memory,
        and bytes that do not match the DB sha256 are never served."""
        headers = sign_headers(
            access_key=self._access_key,
            secret=self._secret,
            method="GET",
            host=self._host,
            path=self._path(key),
            payload=b"",
        )
        chunks: list[bytes] = []
        total = 0
        digest = hashlib.sha256()
        try:
            async with (
                httpx.AsyncClient(timeout=_TIMEOUT, transport=self._transport) as client,
                client.stream("GET", self._url(key), headers=headers) as response,
            ):
                if response.status_code == 404:
                    raise StorageError("object storage object not found")
                if response.status_code != 200:
                    raise StorageError(
                        f"object storage GET failed with status {response.status_code}"
                    )
                declared = response.headers.get("content-length")
                if declared is not None:
                    try:
                        if int(declared) > max_bytes:
                            raise StorageError("object storage object is larger than expected")
                    except ValueError:
                        raise StorageError("object storage object size is invalid") from None
                async for chunk in response.aiter_bytes(64 * 1024):
                    total += len(chunk)
                    if total > max_bytes:
                        raise StorageError("object storage object is larger than expected")
                    digest.update(chunk)
                    chunks.append(chunk)
        except httpx.HTTPError as exc:
            raise StorageError(f"object storage GET failed: {type(exc).__name__}") from None
        if expected_sha256 and digest.hexdigest() != expected_sha256.lower():
            raise StorageError("object storage object does not match its checksum")
        return b"".join(chunks)

    async def delete(self, key: str) -> None:
        # S3 delete is idempotent: 204 even when the object is already gone.
        response = await self._request("DELETE", key)
        if response.status_code not in (200, 204, 404):
            raise StorageError(f"object storage DELETE failed with status {response.status_code}")
