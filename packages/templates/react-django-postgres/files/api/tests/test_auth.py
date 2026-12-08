import json
from typing import Any

import pytest
from django.test import Client

from accounts.models import User

pytestmark = pytest.mark.django_db

CREDS = {"email": "Ada@Example.com", "password": "correct horse"}


def post(client: Client, url: str, body: Any = None) -> Any:
    data = json.dumps({} if body is None else body)
    return client.post(url, data=data, content_type="application/json")


def register(client: Client, body: Any = None) -> Any:
    return post(client, "/auth/register", CREDS if body is None else body)


def test_health_responds_ok(client: Client) -> None:
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}


def test_register_creates_the_user_lowercases_the_email_and_starts_a_session(
    client: Client,
) -> None:
    res = register(client)
    assert res.status_code == 201
    assert res.json()["email"] == "ada@example.com"
    me = client.get("/me")
    assert me.status_code == 200
    assert me.json()["email"] == "ada@example.com"
    assert me.json()["role"] == "member"


def test_register_never_stores_the_password_in_plain_text(client: Client) -> None:
    register(client)
    assert CREDS["password"] not in User.objects.get().password_hash


def test_register_rejects_a_duplicate_email_with_409(client: Client) -> None:
    register(client)
    assert register(client).status_code == 409


def test_register_rejects_a_bad_email_or_short_password_with_400(client: Client) -> None:
    assert register(client, {"email": "nope", "password": "correct horse"}).status_code == 400
    assert register(client, {"email": "a@b.co", "password": "short"}).status_code == 400
    assert register(client, {}).status_code == 400


def test_register_refuses_a_body_that_is_not_json(client: Client) -> None:
    res = client.post(
        "/auth/register", data="email=a@b.co&password=correct horse", content_type="text/plain"
    )
    assert res.status_code == 400


def test_login_accepts_the_right_password_and_rejects_the_wrong_one(client: Client) -> None:
    register(client)
    ok = post(Client(), "/auth/login", CREDS)
    assert ok.status_code == 200
    assert "sid" in ok.cookies
    bad = post(Client(), "/auth/login", {**CREDS, "password": "wrong password"})
    assert bad.status_code == 401
    unknown = post(Client(), "/auth/login", {"email": "who@x.co", "password": "whatever1"})
    assert unknown.status_code == 401


def test_logout_ends_the_session(client: Client) -> None:
    register(client)
    assert post(client, "/auth/logout").status_code == 204
    assert client.get("/me").status_code == 401


def test_me_needs_a_session(client: Client) -> None:
    assert client.get("/me").status_code == 401
    client.cookies["sid"] = "garbage"
    assert client.get("/me").status_code == 401


def test_every_response_is_locked_down_for_a_browser(client: Client) -> None:
    res = client.get("/health")
    assert res["X-Content-Type-Options"] == "nosniff"
    assert res["Cache-Control"] == "no-store"
    assert "frame-ancestors 'none'" in res["Content-Security-Policy"]
    assert res["Referrer-Policy"] == "no-referrer"


def test_login_answers_429_after_too_many_wrong_passwords_and_a_right_one_clears_the_count(
    client: Client, settings: Any
) -> None:
    settings.LOGIN_FAILURE_LIMIT = 3
    register(client)
    wrong = {**CREDS, "password": "wrong password"}
    assert post(Client(), "/auth/login", wrong).status_code == 401
    assert post(Client(), "/auth/login", CREDS).status_code == 200
    for _ in range(3):
        assert post(Client(), "/auth/login", wrong).status_code == 401
    assert post(Client(), "/auth/login", CREDS).status_code == 429
