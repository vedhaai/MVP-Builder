import hashlib
import json
import re
import secrets
import time
from datetime import timedelta
from typing import Any

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.db import IntegrityError, transaction
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_POST

from .models import Session, User

COOKIE = "sid"
SESSION_DAYS = 7
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

# A real hash of a throwaway password, so a login for an unknown email takes as long as a known one.
DUMMY_HASH = make_password("not-a-real-password")

# Wrong-password tries per address and email, in this process only (a fleet needs a shared store).
FAILURE_WINDOW_SECONDS = 15 * 60
_failures: dict[str, tuple[int, float]] = {}


def reset_login_failures() -> None:
    _failures.clear()


def login_blocked(key: str) -> bool:
    entry = _failures.get(key)
    if entry is None:
        return False
    count, reset_at = entry
    if reset_at <= time.monotonic():
        del _failures[key]
        return False
    return count >= settings.LOGIN_FAILURE_LIMIT


def note_login_failure(key: str) -> None:
    now = time.monotonic()
    if len(_failures) > 10_000:
        for k in [k for k, (_, reset_at) in _failures.items() if reset_at <= now]:
            del _failures[k]
    count, reset_at = _failures.get(key, (0, 0.0))
    _failures[key] = (count + 1, reset_at) if reset_at > now else (1, now + FAILURE_WINDOW_SECONDS)


def error(message: str, status: int) -> JsonResponse:
    return JsonResponse({"error": message}, status=status)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def read_credentials(request: HttpRequest) -> tuple[str, str] | None:
    """The email (trimmed, lowercase) and password from a JSON body, or None if not valid."""
    if request.content_type != "application/json":
        return None
    try:
        body: Any = json.loads(request.body)
    except ValueError:
        return None
    if not isinstance(body, dict):
        return None
    email, password = body.get("email"), body.get("password")
    if not isinstance(email, str) or not isinstance(password, str):
        return None
    email = email.strip().lower()
    if not EMAIL_RE.match(email) or not 8 <= len(password) <= 200:
        return None
    return email, password


def set_session_cookie(response: HttpResponse, token: str, max_age: int) -> None:
    response.set_cookie(
        COOKIE,
        token,
        max_age=max_age,
        httponly=True,
        samesite="Lax",
        secure=settings.PRODUCTION,
        path="/",
    )


def start_session(response: HttpResponse, user: User) -> None:
    token = secrets.token_urlsafe(32)
    Session.objects.create(
        token_hash=hash_token(token),
        user=user,
        expires_at=timezone.now() + timedelta(days=SESSION_DAYS),
    )
    set_session_cookie(response, token, SESSION_DAYS * 24 * 3600)


def current_user(request: HttpRequest) -> User | None:
    token = request.COOKIES.get(COOKIE)
    if not token:
        return None
    session = (
        Session.objects.select_related("user")
        .filter(token_hash=hash_token(token), expires_at__gt=timezone.now())
        .first()
    )
    return session.user if session else None


@require_GET
def health(request: HttpRequest) -> JsonResponse:
    return JsonResponse({"status": "ok"})


@require_POST
def register(request: HttpRequest) -> JsonResponse:
    creds = read_credentials(request)
    if creds is None:
        return error("Enter a valid email and a password of at least 8 characters.", 400)
    email, password = creds
    try:
        with transaction.atomic():
            user = User.objects.create(email=email, password_hash=make_password(password))
    except IntegrityError:
        return error("An account with that email already exists.", 409)
    response = JsonResponse({"id": str(user.id), "email": user.email}, status=201)
    start_session(response, user)
    return response


@require_POST
def login(request: HttpRequest) -> JsonResponse:
    creds = read_credentials(request)
    if creds is None:
        return error("Wrong email or password.", 401)
    email, password = creds
    key = f"{request.META.get('REMOTE_ADDR', '')}|{email}"
    if login_blocked(key):
        return error("Too many wrong tries. Wait a few minutes and try again.", 429)
    user = User.objects.filter(email=email).first()
    ok = check_password(password, user.password_hash if user else DUMMY_HASH)
    if user is None or not ok:
        note_login_failure(key)
        return error("Wrong email or password.", 401)
    _failures.pop(key, None)
    response = JsonResponse({"id": str(user.id), "email": user.email})
    start_session(response, user)
    return response


@require_POST
def logout(request: HttpRequest) -> HttpResponse:
    token = request.COOKIES.get(COOKIE)
    if token:
        Session.objects.filter(token_hash=hash_token(token)).delete()
    response = HttpResponse(status=204)
    set_session_cookie(response, "", 0)
    return response


@require_GET
def me(request: HttpRequest) -> JsonResponse:
    user = current_user(request)
    if user is None:
        return error("Not signed in.", 401)
    return JsonResponse({"id": str(user.id), "email": user.email, "role": user.role})
