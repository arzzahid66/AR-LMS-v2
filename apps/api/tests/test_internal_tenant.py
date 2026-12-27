"""Deploy slice: X-Internal-Tenant-Host is trusted only with the shared secret."""

import pytest
from pydantic import SecretStr
from starlette.requests import Request

from app.core import tenancy
from app.core.config import Settings

SECRET = "s" * 32


def _request(headers: dict[str, str]) -> Request:
    raw = [(k.lower().encode(), v.encode()) for k, v in headers.items()]
    return Request({"type": "http", "headers": raw})


def _settings(monkeypatch: pytest.MonkeyPatch, secret: str | None) -> None:
    settings = Settings(
        database_url=SecretStr("postgresql+asyncpg://u:p@h/db"),
        jwt_secret=SecretStr("j" * 32),
        internal_tenant_secret=SecretStr(secret) if secret else None,
    )
    monkeypatch.setattr(tenancy, "get_settings", lambda: settings)


def test_forwarded_host_trusted_with_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, SECRET)
    request = _request(
        {
            "host": "api.example.net",
            "x-internal-tenant-host": "Al-Noor.Schools.Example.com",
            "x-internal-tenant-secret": SECRET,
        }
    )
    assert tenancy.request_host(request) == "al-noor.schools.example.com"


@pytest.mark.parametrize(
    "headers",
    [
        {"x-internal-tenant-host": "al-noor.schools.example.com"},  # no secret presented
        {
            "x-internal-tenant-host": "al-noor.schools.example.com",
            "x-internal-tenant-secret": "wrong",
        },
        {"x-internal-tenant-host": "not a host!", "x-internal-tenant-secret": SECRET},
        {"x-internal-tenant-host": "localhost", "x-internal-tenant-secret": SECRET},
    ],
)
def test_forwarded_host_ignored_without_valid_secret(
    monkeypatch: pytest.MonkeyPatch, headers: dict[str, str]
) -> None:
    _settings(monkeypatch, SECRET)
    assert (
        tenancy.request_host(_request({"host": "api.example.net", **headers})) == "api.example.net"
    )


def test_forwarded_host_ignored_when_secret_not_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, None)
    request = _request(
        {
            "host": "al-noor.schools.example.com",
            "x-internal-tenant-host": "other.schools.example.com",
            "x-internal-tenant-secret": SECRET,
        }
    )
    assert tenancy.request_host(request) == "al-noor.schools.example.com"


def test_short_internal_secret_refused() -> None:
    settings = Settings(
        database_url=SecretStr("postgresql+asyncpg://u:p@h/db"),
        jwt_secret=SecretStr("j" * 32),
        internal_tenant_secret=SecretStr("short"),
    )
    with pytest.raises(RuntimeError, match="INTERNAL_TENANT_SECRET"):
        settings.check_safe_to_start()
