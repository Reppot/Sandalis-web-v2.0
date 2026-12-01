from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.config import Settings


def make_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "DATABASE_URL": "postgresql+asyncpg://test:test@127.0.0.1:5432/config_test",
        "JWT_SECRET": "x" * 64,
        "ENV": "prod",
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
