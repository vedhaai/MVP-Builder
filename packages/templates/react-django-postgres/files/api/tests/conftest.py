from typing import Any

import pytest

from accounts.views import reset_login_failures


@pytest.fixture(autouse=True)
def fast_password_hashing(settings: Any) -> None:
    """The real hasher is slow on purpose; tests use a quick one."""
    settings.PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]


@pytest.fixture(autouse=True)
def fresh_login_limiter() -> None:
    reset_login_failures()
