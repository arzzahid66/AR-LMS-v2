import os

from app.core import monitoring


def test_monitoring_off_without_dsn(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    monkeypatch.setattr(monitoring, "_started", False)
    assert monitoring.init_monitoring("test") is False


def test_monitoring_on_with_dsn(monkeypatch):
    monkeypatch.setenv("SENTRY_DSN", "https://public@example.invalid/1")
    monkeypatch.setattr(monitoring, "_started", False)
    assert monitoring.init_monitoring("test") is True
    assert monitoring.init_monitoring("test") is False  # once only
    os.environ.pop("SENTRY_DSN", None)
