"""Settings. Everything that changes between machines comes from the environment."""

import os
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from django.core.management.utils import get_random_secret_key

BASE_DIR = Path(__file__).resolve().parent.parent

DEFAULT_DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:5432/app"


def database_from_url(url: str) -> dict[str, Any]:
    """Turn postgres://user:password@host:port/name?sslmode=require into a Django database entry."""
    parts = urlparse(url)
    if parts.scheme not in ("postgres", "postgresql"):
        raise ValueError("DATABASE_URL must start with postgres:// or postgresql://")
    options = dict(pair.split("=", 1) for pair in parts.query.split("&") if "=" in pair)
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": parts.path.lstrip("/"),
        "USER": unquote(parts.username or ""),
        "PASSWORD": unquote(parts.password or ""),
        "HOST": parts.hostname or "localhost",
        "PORT": str(parts.port or 5432),
        "OPTIONS": {k: v for k, v in options.items() if k == "sslmode"},
    }


PRODUCTION = os.environ.get("DJANGO_ENV") == "production"
DEBUG = os.environ.get("DJANGO_DEBUG") == "1"

if PRODUCTION and not os.environ.get("SECRET_KEY"):
    raise RuntimeError("SECRET_KEY must be set when DJANGO_ENV=production")
# Outside production a missing key is replaced by a random one for this process, never by a fixed
# string that is public in the repository. (Sessions here are stored in the database, so nothing
# breaks when the key changes between restarts.)
SECRET_KEY = os.environ.get("SECRET_KEY") or get_random_secret_key()

# The web app proxies /api to this service, so the host header is the API's own address.
ALLOWED_HOSTS = [
    h.strip()
    for h in os.environ.get("ALLOWED_HOSTS", "localhost,127.0.0.1,testserver").split(",")
    if h.strip()
]

INSTALLED_APPS = ["accounts"]
# No CSRF middleware on purpose: the API takes only JSON (other content types are refused) and the
# session cookie is SameSite=Lax, so another site cannot make a browser send a signed-in request.
MIDDLEWARE = ["django.middleware.security.SecurityMiddleware", "config.middleware.api_headers"]
SECURE_REFERRER_POLICY = "no-referrer"
# Production browsers must only reach this API over https (Django sends this header on https only).
SECURE_HSTS_SECONDS = 31536000 if PRODUCTION else 0
SECURE_HSTS_INCLUDE_SUBDOMAINS = PRODUCTION
# Wrong-password tries allowed per address and email in 15 minutes before login answers 429.
LOGIN_FAILURE_LIMIT = int(os.environ.get("LOGIN_FAILURE_LIMIT", "10"))
ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
APPEND_SLASH = False

DATABASES = {"default": database_from_url(os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL))}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "UTC"
