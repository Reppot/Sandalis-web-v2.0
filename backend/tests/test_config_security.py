from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.core.errors import PermissionDeniedError, UnauthorizedError
from app.core.i18n import Translator
from app.services.discord_oauth import safe_return_to, unseal, verify_state


def make_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "DATABASE_URL": "postgresql+asyncpg://test:test@127.0.0.1:5432/config_test",
        "JWT_SECRET": "x" * 64,
        "ENV": "prod",
        "FRONTEND_URL": "https://chronum.example",
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


def test_production_settings_require_a_strong_jwt_secret() -> None:
    with pytest.raises(ValidationError, match="JWT_SECRET must be at least 32 bytes"):
        make_settings(JWT_SECRET="short")


def test_production_settings_accept_a_strong_hmac_secret() -> None:
    assert make_settings(JWT_ALG="HS512", JWT_SECRET="x" * 64).JWT_ALG == "HS512"


def test_only_supported_hmac_algorithms_are_accepted() -> None:
    with pytest.raises(ValidationError):
        make_settings(JWT_ALG="none")


def test_production_does_not_allow_localhost_cors_by_default(monkeypatch) -> None:
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    assert make_settings(_env_file=None).CORS_ORIGINS == []


def test_production_always_uses_secure_session_cookies() -> None:
    assert make_settings(COOKIE_SECURE=False).COOKIE_SECURE is True


@pytest.mark.parametrize("url", [
    "http://localhost:3000", "http://chronum.example", "https://localhost",
    "https://127.0.0.1", "https://[::1]", "https://user@chronum.example",
    "https://chronum.example/some/path", "https://chronum.example:bad",
])
def test_production_requires_a_public_https_frontend(url: str) -> None:
    with pytest.raises(ValidationError, match="FRONTEND_URL"):
        make_settings(FRONTEND_URL=url)


def test_production_rejects_placeholder_secrets_even_if_long() -> None:
    with pytest.raises(ValidationError, match="placeholder"):
        make_settings(JWT_SECRET="change-me-" + "x" * 40)


def test_oauth_redirect_rejects_backslashes_and_control_characters() -> None:
    base = "https://chronum.example"
    for candidate in ("//evil.example", "/\\evil.example", "/ok\r\nX-Test: bad", "javascript:alert(1)"):
        assert safe_return_to(candidate, base) == base
    assert safe_return_to("/planning?tab=map", base) == base + "/planning?tab=map"
    assert safe_return_to(base + "/orders", base) == base + "/orders"


def test_oauth_rejects_non_ascii_state_and_setup_cookie() -> None:
    for candidate in ("x.я", "я.x"):
        with pytest.raises(UnauthorizedError):
            verify_state(candidate)
        assert unseal(candidate) is None


def test_permission_errors_without_scope_have_no_unfilled_placeholder() -> None:
    message = PermissionDeniedError().localize(Translator(locale="en"))
    assert "{" not in message
    assert "reports:delete" in PermissionDeniedError(params={"scopes": "reports:delete"}).localize(Translator(locale="en"))
