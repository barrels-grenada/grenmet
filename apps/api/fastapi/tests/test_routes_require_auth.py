"""Every non-public route refuses a logged-out request (issue #2343).

Each API route outside the ``public`` audience zone (ADR-0025) is called once per
method with no credentials, dummy path parameters and no body. The answer must be 401
or 403: never a success, a 404 or other answer that ran the handler, and never a 5xx.
A new route that forgets its auth dependency fails here.

Routes that are public by design but live outside the ``public`` zone are listed in
``ALLOWED`` with the reason. Never add a route to make this pass: give it an auth
dependency, or move it to the ``public`` zone if anyone may call it.
"""

import re
import uuid
from typing import Any

import httpx
import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts
from pydantic import SecretStr

from src.bookings.config import bookings_settings
from src.config import settings
from src.content_distribution.config import content_distribution_settings
from src.feature_flags import releases
from src.main import app
from src.monitoring.config import monitoring_settings
from src.rate_limit import limiter
from src.wxwatch.config import wxwatch_settings

API = settings.API_V1_STR
REFUSED = {401, 403}
DUMMY_UUID = str(uuid.UUID(int=0x2343))

#: (method, path template) of routes that take no session by design, and why.
#: Paths are relative to the API prefix. Keep this short: never add a route to make
#: the test pass.
ALLOWED: dict[tuple[str, str], str] = {
    (
        "POST",
        "/auth/token",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/sessions",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/sessions/access-token",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/sessions/refresh",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/sessions/state",
    ): "Authenticated by the session token in the body, locked or open.",
    (
        "POST",
        "/auth/sessions/unlock/options",
    ): "Authenticated by the session token in the body, locked or open.",
    (
        "POST",
        "/auth/sessions/unlock",
    ): "Authenticated by the session token in the body, locked or open.",
    (
        "POST",
        "/auth/sessions/logout",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/sessions/logout-all",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/password/recovery",
    ): "password recovery: same reply for every address, capped",
    ("POST", "/auth/password/reset"): "the single-use reset link is the proof",
    (
        "POST",
        "/auth/password/reset/sign-in",
    ): "the single-use reset link is the proof; two-step accounts also need the authenticator",
    (
        "POST",
        "/auth/password/setup",
    ): "requests a setup link: same reply for every address, capped",
    (
        "POST",
        "/auth/password/setup/confirm",
    ): "the single-use verification link is the proof",
    (
        "POST",
        "/auth/closed-account/code",
    ): "asks for a code: same reply for every address, capped",
    (
        "POST",
        "/auth/closed-account/check",
    ): "carries its own proof: the emailed code and the authenticator",
    (
        "POST",
        "/auth/closed-account/export",
    ): "requires the ten-minute proof from the closed account check, without spending it",
    (
        "POST",
        "/auth/closed-account/restore",
    ): "carries its own proof: a one-use token from the check",
    (
        "POST",
        "/auth/closed-account/wipe",
    ): "carries its own proof: a one-use token from the check",
    (
        "POST",
        "/auth/email-code/start",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/email-code/verify",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "GET",
        "/auth/terms/current",
    ): "public and the same for everyone: the Terms and Privacy Notice versions in force",
    (
        "POST",
        "/auth/google/start",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/google/complete",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/google/finish",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/passkeys/sign-in/options",
    ): "passkey sign-in: starts a ceremony for a signed-out visitor; answers 404 while the passkeys flag is off",
    (
        "POST",
        "/auth/passkeys/sign-in/verify",
    ): "passkey sign-in: the signed assertion is the proof; answers 404 while the passkeys flag is off",
    (
        "POST",
        "/auth/email-code/link",
    ): "sign-in: the one-use Continue link of the code email is the proof",
    (
        "POST",
        "/auth/newsletter/subscribe",
    ): "public newsletter box: same reply for every address, Turnstile and rate limits",
    (
        "POST",
        "/auth/newsletter/confirm/preview",
    ): "the single-use newsletter confirmation link is the proof; read-only",
    (
        "POST",
        "/auth/newsletter/confirm",
    ): "the single-use newsletter confirmation link is the proof",
    (
        "POST",
        "/auth/onboarding/activate",
    ): "the single-use activation secret is the proof",
    (
        "POST",
        "/auth/onboarding/staff-invitation",
    ): "the secret in the invitation email is the proof; read-only, signs nobody in",
    (
        "POST",
        "/auth/users/signup",
    ): "retired sign-up: answers like email-code start, creates nothing",
    (
        "POST",
        "/auth/superuser-invitations/code",
    ): "the invitation token is the proof",
    (
        "POST",
        "/auth/superuser-invitations/accept",
    ): "the invitation token and emailed code are the proof",
    (
        "GET",
        "/auth/apps/{app}",
    ): "describes an app's sign-in options to signed-out visitors",
    (
        "POST",
        "/auth/apps/{app}/login",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/email-code/start",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/email-code/verify",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/phone-code/start",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/phone-code/verify",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/google/start",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/google/complete",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/google/finish",
    ): "sign-in: the request carries its own proof (password, code, token or Google state)",
    (
        "POST",
        "/auth/apps/{app}/handoff",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/apps/{app}/handoff/redeem",
    ): "the one-use handoff code and the app's client secret are the proof",
    (
        "POST",
        "/auth/apps/{app}/deleted-accounts/check",
    ): "server to server: the app's client secret in the body is the proof",
    (
        "POST",
        "/auth/account/apps",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/account/apps/{app}/join",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/account/apps/{app}/leave",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    (
        "POST",
        "/auth/account/apps/{app}/consent",
    ): "the account session secret travels in the body, not a header; a wrong one is 401",
    ("GET", "/utils/health-check/"): "liveness probe",
    ("GET", "/utils/ready/"): "readiness probe",
    ("GET", "/wxwatch/ready"): "readiness probe",
    ("POST", "/webhooks/resend"): "provider webhook, verified by its signature",
    (
        "POST",
        "/billing/webhooks/stripe",
    ): "provider webhook, verified by its signature",
    (
        "GET",
        "/push/vapid-public-key",
    ): "the Web Push public key browsers need before subscribing",
    (
        "POST",
        "/push/subscriptions",
    ): "public browser push sign-up (the endpoint must be a known push service)",
    (
        "DELETE",
        "/push/subscriptions",
    ): "the push endpoint URL is the capability; unknown endpoints succeed",
    ("POST", "/subscriptions"): "public mailing-list sign-up, confirmed by email",
    (
        "GET",
        "/subscriptions/confirm",
    ): "the signed token from the confirmation email is the proof",
    (
        "GET",
        "/subscriptions/preferences",
    ): "the signed token from a list email is the proof",
    (
        "POST",
        "/subscriptions/preferences/unsubscribe",
    ): "the signed token from a list email is the proof",
    (
        "GET",
        "/subscriptions/unsubscribe",
    ): "the signed token from a list email is the proof",
    (
        "GET",
        "/subscriptions/unsubscribe/confirm",
    ): "the signed token from a list email is the proof",
    (
        "POST",
        "/subscriptions/unsubscribe",
    ): "the signed token from a list email is the proof",
    (
        "POST",
        "/contact/messages",
    ): "public contact form (Turnstile and rate limits)",
    (
        "POST",
        "/contact/data-requests",
    ): "deprecated anonymous data request form (Turnstile and rate limits); the signed-in route is POST /contact/me/data-requests",
    ("POST", "/feedback"): "public feedback form",
    (
        "GET",
        "/environment/air",
    ): "public CAMS data for the weather site (ADR-0025 legacy path)",
    (
        "GET",
        "/environment/marine",
    ): "public Copernicus data for the weather site (legacy path)",
    ("GET", "/flights/board"): "public cached flight board (legacy path)",
    (
        "GET",
        "/events/listings",
    ): "public event browsing; a session only personalises (legacy path)",
    (
        "GET",
        "/events/listings/{slug}",
    ): "public event page; a session only personalises (legacy path)",
    (
        "GET",
        "/events/groups",
    ): "public group browsing; a session only personalises (legacy path)",
    (
        "GET",
        "/events/groups/{slug}",
    ): "public group page; a session only personalises (legacy path)",
    (
        "GET",
        "/events/organisers/{slug}",
    ): "public organiser profile (legacy path)",
    (
        "GET",
        "/events/people/{handle}",
    ): "member profile honouring its visibility setting (legacy path)",
}


def _segments(path: str) -> list[str]:
    return [segment for segment in path.split("/") if segment]


def _is_public_zone(path: str) -> bool:
    """``/api/v1/<domain>/public/...`` (or deeper), or outside ``/api/v1``.

    Only the public CAP feeds (``/api/cap/...``) and the API reference page live outside
    the versioned prefix; ``tests/test_api_conventions.py`` keeps it that way.
    """
    if not path.startswith(f"{API}/"):
        return True
    return "public" in _segments(path)[3:]


def _allowed(method: str, path: str) -> bool:
    return (method, path.removeprefix(API)) in ALLOWED


#: Path parameters that must name something real for the route to reach its auth check.
KNOWN_VALUES = {"app": "events"}


PARAMETER = re.compile(r"\{(\w+)(?::path)?\}")


def _path_params(dependant: Dependant) -> list[Any]:
    found = list(dependant.path_params)
    for child in dependant.dependencies:
        found.extend(_path_params(child))
    return found


def _dummy(route: APIRoute, name: str) -> str:
    """A value of the right type, so the request is not refused as malformed (422)
    before its auth check. Parameters declared in dependencies are included."""
    if name in KNOWN_VALUES:
        return KNOWN_VALUES[name]
    for param in _path_params(route.dependant):
        if param.name != name:
            continue
        annotation: Any = param.field_info.annotation
        if annotation is int:
            return "1"
        if annotation is uuid.UUID:
            return DUMMY_UUID
    return "dummy"


def _cases(application: FastAPI) -> list[tuple[str, str, str]]:
    """(method, path template, URL with dummy parameters) for every guarded route."""
    cases: list[tuple[str, str, str]] = []
    for context in iter_route_contexts(application.routes):
        route = context.original_route
        path = context.path_format
        if not isinstance(route, APIRoute) or path is None:
            continue
        if _is_public_zone(path):
            continue

        def substitute(match: re.Match[str], r: APIRoute = route) -> str:
            return _dummy(r, match.group(1))

        url = PARAMETER.sub(substitute, path)
        cases.extend(
            (method, path, url)
            for method in sorted(context.methods or set())
            if method not in {"HEAD", "OPTIONS"} and not _allowed(method, path)
        )
    return cases


async def _offenders(
    client: httpx.AsyncClient, cases: list[tuple[str, str, str]]
) -> list[str]:
    client.cookies.clear()
    offenders = []
    for method, template, url in cases:
        response = await client.request(method, url)
        if response.status_code not in REFUSED:
            offenders.append(f"{method} {template} -> {response.status_code}")
    return offenders


CASES = _cases(app)


def test_the_walk_finds_routes() -> None:
    assert len(CASES) > 100


def test_allowlist_names_only_existing_routes() -> None:
    templates = {
        (method, context.path_format)
        for context in iter_route_contexts(app.routes)
        if isinstance(context.original_route, APIRoute)
        and context.path_format is not None
        for method in (context.methods or set())
    }
    relative = {(method, path.removeprefix(API)) for method, path in templates}
    stale = sorted(set(ALLOWED) - relative)
    assert stale == [], f"Allowlisted routes that no longer exist: {stale}"
    assert all(reason.strip() for reason in ALLOWED.values())


@pytest.fixture
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    """Switch on what answers before the auth check when it is off, so the check runs.

    Machine routes answer 503 or 404 while their shared secret is unset, and business
    self sign-up answers 404 while it is switched off.
    """
    from dataclasses import replace

    monkeypatch.setattr(
        releases,
        "RELEASE_SWITCHES",
        tuple(
            replace(switch, local=True)
            if switch == releases.PURCHASE_ORDERS
            else switch
            for switch in releases.RELEASE_SWITCHES
        ),
    )
    secret = SecretStr("route-guard-test-secret-" + "x" * 32)
    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", secret)
    monkeypatch.setattr(monitoring_settings, "PROBE_TOKEN", secret)
    monkeypatch.setattr(
        content_distribution_settings, "CMS_DISTRIBUTION_SECRET", secret
    )
    monkeypatch.setattr(bookings_settings, "SELF_SIGNUP_ENABLED", True)


@pytest.mark.usefixtures("configured", "db_async")
async def test_every_non_public_route_refuses_a_logged_out_request(
    async_client: httpx.AsyncClient,
) -> None:
    offenders = await _offenders(async_client, CASES)
    assert offenders == [], "Routes that answer a logged-out request:\n" + "\n".join(
        offenders
    )


async def test_the_guard_catches_a_route_without_auth() -> None:
    """The walk flags a route that forgets its auth dependency, and only that one."""

    def signed_in() -> None:
        raise HTTPException(status_code=401)

    probe = FastAPI()

    @probe.get(f"{API}/things/me/{{thing_id}}", dependencies=[Depends(signed_in)])
    def guarded(thing_id: uuid.UUID) -> dict[str, str]:
        return {"id": str(thing_id)}

    @probe.get(f"{API}/things/admin/{{thing_id}}")
    def forgotten(thing_id: int) -> dict[str, int]:
        return {"id": thing_id}

    @probe.get(f"{API}/things/public/list")
    def listed() -> list[str]:
        return []

    cases = _cases(probe)
    assert {template for _method, template, _url in cases} == {
        f"{API}/things/me/{{thing_id}}",
        f"{API}/things/admin/{{thing_id}}",
    }
    transport = httpx.ASGITransport(app=probe)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
        assert await _offenders(client, cases) == [
            f"GET {API}/things/admin/{{thing_id}} -> 200"
        ]
