"""Vercel live-testing entrypoint (api/index.py): routing + lifespan, no database.

The engines are created in the lifespan but never connect for /health, so stub
URLs are enough. Real secrets are never used here.
"""

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.index import app
from app.core.config import get_settings
from app.platform.config import get_platform_settings

_STUB_ENV = {
    "APP_ENV": "production",
    "DATABASE_URL": "postgresql+asyncpg://stub:stub@127.0.0.1:9/stub",
    "PLATFORM_DATABASE_URL": "postgresql+asyncpg://stub:stub@127.0.0.1:9/stub",
    "JWT_SECRET": "test-only-jwt-secret-0123456789abcdef",
    "PLATFORM_JWT_SECRET": "test-only-platform-secret-0123456789",
    "INTERNAL_TENANT_SECRET": "test-only-tenant-secret-0123456789ab",
    "SCHOOL_BASE_DOMAIN": "schools.example.com",
    "PLATFORM_HOST": "admin.example.com",
}


@pytest.fixture
def vercel_client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    for key, value in _STUB_ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("DEV_MODE", raising=False)
    get_settings.cache_clear()
    get_platform_settings.cache_clear()
    with TestClient(app) as client:
        yield client
    get_settings.cache_clear()
    get_platform_settings.cache_clear()


def test_entrypoint_is_fastapi_instance() -> None:
    # Vercel's FastAPI detection loads a top-level FastAPI instance named `app`.
    assert isinstance(app, FastAPI)
    assert app.docs_url is None
    assert app.openapi_url is None


def test_root_is_status_not_404(vercel_client: TestClient) -> None:
    resp = vercel_client.get("/")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "service": "FSS LMS API"}


def test_vercel_json_rewrites_all_paths_to_function() -> None:
    # Without this rewrite Vercel only sends /api/* to api/index.py and every
    # real route (/health, /api/v1/*, /platform/v1/*) returns Vercel's own
    # 404 NOT_FOUND page instead of reaching FastAPI.
    import json
    from pathlib import Path

    config = json.loads((Path(__file__).parent.parent / "vercel.json").read_text())
    assert {"source": "/(.*)", "destination": "/api/index.py"} in config["rewrites"]


def test_school_health_through_entrypoint(vercel_client: TestClient) -> None:
    resp = vercel_client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


def test_platform_route_reaches_platform_app(vercel_client: TestClient) -> None:
    # Unauthenticated platform route: 401 proves /platform/* was routed to the
    # platform app (the school app would 404), without needing a database.
    resp = vercel_client.get("/platform/v1/schools")
    assert resp.status_code in (401, 403, 422)
