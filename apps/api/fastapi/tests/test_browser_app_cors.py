"""Browser-only apps call the API from their own hosts (#2697).

Printix, Shop Keeper, Salesbus and Janitor are static apps with no server of their own
(ADR-0061, ADR-0063): the browser calls the API across origins, so CORS is the
only host rule that applies to them. They hold no cookie, so no cookie domain
is involved, and the commerce ``apps=`` rule is by the app key in the token,
never by host.

- Each environment's committed origin list names its own app hosts and none of
  the other environment's.
- The registry address of each app (``*_APP_URL`` in the deploy compose file) is
  on that list, so the address the API believes in is one it also answers.
- A sale's preflight passes: the till sends ``Idempotency-Key`` and the
  organisation header from the browser.
"""

import re
from pathlib import Path

import pytest
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import PlainTextResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from src.config import parse_cors
from src.main import cors_options

ROOT = Path(__file__).resolve().parents[4]
DOCKER = ROOT / "infra" / "docker"
COMPOSE = DOCKER / "docker-compose.deploy.yml"

#: (env file, its base domain, the other environment's base domain)
ENVIRONMENTS = [
    pytest.param("staging.env", "staging.barrels.gd", "barrels.gd", id="staging"),
    pytest.param("production.env", "barrels.gd", "staging.barrels.gd", id="production"),
]
#: Host label and registry setting of each browser-only app.
BROWSER_APPS = [
    ("scan", "TICKETING_APP_URL"),
    ("shopkeeper", "SHOPKEEPER_APP_URL"),
    ("salesbus", "SALESBUS_APP_URL"),
    ("janitor", "JANITOR_APP_URL"),
]
#: The Cloudflare Pages dev preview of barrels.gd (apps/web/barrels, #2183).
BARRELS_PREVIEW_ORIGIN = "https://dev.barrels-site.pages.dev"
SALE_PATH = "/api/v1/commerce/org/sales"
#: What a browser asks for before the till's sale request (lower case, as sent).
SALE_HEADERS = "authorization,content-type,idempotency-key,x-barrels-organisation"


def _setting(env_file: str, key: str) -> str:
    match = re.search(rf"^{key}=(.+)$", (DOCKER / env_file).read_text(), re.M)
    assert match, f"{key} is not set in {env_file}"
    return match.group(1).strip()


def _origins(env_file: str) -> list[str]:
    parsed = parse_cors(_setting(env_file, "BACKEND_CORS_ORIGINS"))
    assert isinstance(parsed, list)
    return [str(origin).rstrip("/") for origin in parsed]


def _client(origins: list[str]) -> TestClient:
    """A bare app behind the API's own CORS settings for these origins."""

    async def sale(_request: object) -> PlainTextResponse:
        return PlainTextResponse("ok")

    app = Starlette(
        routes=[Route(SALE_PATH, sale, methods=["GET", "POST"])],
        middleware=[Middleware(CORSMiddleware, **cors_options(origins))],
    )
    return TestClient(app)


def _preflight(client: TestClient, origin: str) -> tuple[int, str | None]:
    response = client.options(
        SALE_PATH,
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": SALE_HEADERS,
        },
    )
    return response.status_code, response.headers.get("access-control-allow-origin")


@pytest.mark.parametrize(("env_file", "domain", "other"), ENVIRONMENTS)
def test_origin_list_names_its_own_app_hosts_and_no_other_environment(
    env_file: str, domain: str, other: str
) -> None:
    assert _setting(env_file, "BASE_DOMAIN") == domain
    origins = _origins(env_file)
    for label, _ in BROWSER_APPS:
        assert f"https://{label}.{domain}" in origins, label
        assert f"https://{label}.{other}" not in origins, label
    staging_hosts = [origin for origin in origins if ".staging." in origin]
    if domain == "barrels.gd":
        assert staging_hosts == []
        assert BARRELS_PREVIEW_ORIGIN not in origins
    else:
        # The one non-staging host: the dev preview of barrels.gd posts to the
        # staging API (#3109), and production must never list it.
        assert [o for o in origins if o != BARRELS_PREVIEW_ORIGIN] == staging_hosts
        assert BARRELS_PREVIEW_ORIGIN in origins


@pytest.mark.parametrize(
    ("env_file", "domain"),
    [("staging.env", "staging.barrels.gd"), ("production.env", "barrels.gd")],
)
def test_registry_address_of_each_app_is_an_allowed_origin(
    env_file: str, domain: str
) -> None:
    compose = COMPOSE.read_text()
    origins = _origins(env_file)
    for label, setting in BROWSER_APPS:
        match = re.search(rf"^ +{setting}: (\S+)$", compose, re.M)
        assert match, f"{setting} is not passed to the API"
        assert match.group(1) == f"https://{label}.${{BASE_DOMAIN}}"
        assert match.group(1).replace("${BASE_DOMAIN}", domain) in origins


@pytest.mark.parametrize(("env_file", "domain", "other"), ENVIRONMENTS)
def test_sale_preflight_passes_from_the_environments_own_hosts_only(
    env_file: str, domain: str, other: str
) -> None:
    client = _client(_origins(env_file))
    for label in ("shopkeeper", "salesbus"):
        own = f"https://{label}.{domain}"
        assert _preflight(client, own) == (200, own), own
        status, allowed = _preflight(client, f"https://{label}.{other}")
        assert (status, allowed) == (400, None), label


@pytest.mark.parametrize(("env_file", "domain", "other"), ENVIRONMENTS)
def test_answers_carry_no_cors_header_for_the_other_environments_host(
    env_file: str, domain: str, other: str
) -> None:
    client = _client(_origins(env_file))
    own = client.get(SALE_PATH, headers={"Origin": f"https://shopkeeper.{domain}"})
    assert own.headers["access-control-allow-origin"] == f"https://shopkeeper.{domain}"
    foreign = client.get(SALE_PATH, headers={"Origin": f"https://shopkeeper.{other}"})
    assert "access-control-allow-origin" not in foreign.headers


def test_preflight_allows_every_header_the_apps_send() -> None:
    client = _client(["https://shopkeeper.barrels.gd"])
    response = client.options(
        SALE_PATH,
        headers={
            "Origin": "https://shopkeeper.barrels.gd",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": SALE_HEADERS,
        },
    )
    assert response.status_code == 200, response.text
    allowed = {
        name.strip().lower()
        for name in response.headers["access-control-allow-headers"].split(",")
    }
    assert set(SALE_HEADERS.split(",")) <= allowed
    # Nothing is opened wider than the named headers.
    refused = client.options(
        SALE_PATH,
        headers={
            "Origin": "https://shopkeeper.barrels.gd",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-not-a-barrels-header",
        },
    )
    assert refused.status_code == 400


def test_preflight_allows_the_scan_volunteer_headers_from_the_scan_app() -> None:
    client = _client(["https://scan.barrels.gd"])
    response = client.options(
        "/api/v1/events/scan-volunteer/open",
        headers={
            "Origin": "https://scan.barrels.gd",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-scan-invite,x-scan-device",
        },
    )
    assert response.status_code == 200, response.text
    allowed = {
        name.strip().lower()
        for name in response.headers["access-control-allow-headers"].split(",")
    }
    assert {"x-scan-invite", "x-scan-device"} <= allowed


def test_a_429_exposes_its_retry_after_to_the_browser() -> None:
    """A phone app reads the back-off on a 429 only if CORS exposes it (#2855)."""

    async def limited(_request: object) -> PlainTextResponse:
        return PlainTextResponse(
            "slow down", status_code=429, headers={"Retry-After": "60"}
        )

    app = Starlette(
        routes=[Route(SALE_PATH, limited, methods=["POST"])],
        middleware=[
            Middleware(
                CORSMiddleware, **cors_options(["https://shopkeeper.barrels.gd"])
            )
        ],
    )
    response = TestClient(app).post(
        SALE_PATH, headers={"Origin": "https://shopkeeper.barrels.gd"}
    )
    assert response.status_code == 429
    assert response.headers["retry-after"] == "60"
    exposed = {
        name.strip().lower()
        for name in response.headers["access-control-expose-headers"].split(",")
    }
    assert {"retry-after", "x-request-id"} <= exposed
