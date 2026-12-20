#!/usr/bin/env python3
"""Bounded availability checks. No response bodies enter reports.

Checks are unauthenticated, except that staging web hosts sit behind Traefik
basic auth: there the edge credential (STAGING_PROBE_CREDENTIALS, user:password)
is sent. The staging API, every production host and every host that the
staging Traefik does not serve (a Cloudflare Pages app, for example) never
receive it. The one signed-in check is the live API contract subset
(contract.py, #2927): it runs only when CONTRACT_MEMBER_EMAIL and
CONTRACT_MEMBER_PASSWORD are configured, and sends them only to the API origin.

Hosts behind Cloudflare Access (ACCESS_PROTECTED, #2162) and every https host
under the staging domain (STAGING_DOMAIN) get the Access service token
(PROBE_ACCESS_CLIENT_ID and PROBE_ACCESS_CLIENT_SECRET) and no other host does:
never a production host. Without a token, a redirect to our Access team's login is recorded as
"access-gated": the app was not checked, and it is not counted as down.
"""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from uuid import uuid4
from pathlib import Path
import urllib.error
import urllib.parse
import urllib.request

CATALOGUE = (
    Path(__file__).resolve().parents[2] / "packages/ui/src/lib/service-catalogue.json"
)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# (app, environment) pairs that sit behind Cloudflare Access (#2162).
ACCESS_PROTECTED = frozenset({("admin", "production")})
# Our Access team's login host (public: every signed-out visit to admin is
# sent there). Any other team's login, or a renamed team, counts as down.
ACCESS_LOGIN_HOST = "broad-fire-5917.cloudflareaccess.com"
REDIRECTS = frozenset({301, 302, 303, 307, 308})


def access_token():
    client_id = os.environ.get("PROBE_ACCESS_CLIENT_ID", "")
    secret = os.environ.get("PROBE_ACCESS_CLIENT_SECRET", "")
    return (client_id, secret) if client_id and secret else None


STAGING_DOMAIN = "staging.barrels.gd"


def on_staging_domain(origin):
    """True for an https origin that is the staging domain or a subdomain of it."""
    try:
        parsed = urllib.parse.urlsplit(origin or "")
        host, port = parsed.hostname or "", parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and port is None
        and parsed.username is None
        and (host == STAGING_DOMAIN or host.endswith("." + STAGING_DOMAIN))
    )


def is_access_login(location):
    host = urllib.parse.urlsplit(location or "").hostname or ""
    return host == ACCESS_LOGIN_HOST


def request_headers(service, environment):
    headers = {"User-Agent": "Barrels-Availability/1"}
    token = access_token()
    origin = service["environments"][environment]["origin"]
    behind_access = (service["id"], environment) in ACCESS_PROTECTED or (
        environment == "staging" and on_staging_domain(origin)
    )
    if behind_access and token:
        headers["CF-Access-Client-Id"], headers["CF-Access-Client-Secret"] = token
    credentials = os.environ.get("STAGING_PROBE_CREDENTIALS", "")
    # Only the staging Traefik asks for the edge credential. A staging host on
    # another platform (a Cloudflare Pages app) is public and is never sent it.
    behind_traefik = service.get("platform") == "digitalocean"
    if (
        environment == "staging"
        and service["id"] != "api"
        and behind_traefik
        and credentials
    ):
        token = base64.b64encode(credentials.encode()).decode("ascii")
        headers["Authorization"] = f"Basic {token}"
    return headers


def check(service, environment, opener=None):
    entry = service["environments"][environment]
    result = {
        "app": service["id"],
        "owner": service["owner"],
        "environment": environment,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "source": "scheduled-probe",
        "status": "unknown",
        "httpStatus": None,
    }
    if not entry["origin"] or entry["deployment"] == "pending":
        return dict(result, status="pending")
    if service["id"] == "nisa":
        return dict(result, status="protection-only-unverified")
    opener = opener or urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(
            urllib.request.Request(
                entry["origin"] + service["healthPath"],
                headers=request_headers(service, environment),
            ),
            timeout=10,
        ) as response:
            result["httpStatus"] = response.status
            good = response.status == service["expectedStatus"]
            if service.get("expectedBody"):
                body = json.loads(response.read(8192))
                good = (
                    good
                    and isinstance(body, dict)
                    and all(
                        body.get(k) == v for k, v in service["expectedBody"].items()
                    )
                )
            result["status"] = "up" if good else "down"
    except urllib.error.HTTPError as error:
        gated = (
            (service["id"], environment) in ACCESS_PROTECTED
            and access_token() is None
            and error.code in REDIRECTS
            and is_access_login(error.headers.get("Location") if error.headers else "")
        )
        result.update(status="access-gated" if gated else "down", httpStatus=error.code)
    except (OSError, ValueError, urllib.error.URLError):  # fmt: skip
        result["status"] = "down"
    return result


SCAN_API_APP = "printix-scan-api"
SCAN_API_PATH = "/api/v1/printix/public/summary"
# A fixed dummy secret that no pairing can hold. It is 43 characters in the
# urlsafe alphabet, the length of a real secret, so the API passes its length
# check and runs the token_hash lookup before answering 401. A 401 therefore
# proves the app, the rate limiter and the database lookup all answered. A
# shorter value would be refused before the database. Never logged.
SCAN_API_PROBE_SECRET = "barrels-probe-never-issued-pairing-secret-00"


def check_scan_api(api_service, environment, opener=None):
    """The Printix scanner's read-only summary route must refuse an unknown pairing."""
    entry = api_service["environments"][environment]
    result = {
        "app": SCAN_API_APP,
        "owner": "barrels",
        "environment": environment,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "source": "scheduled-probe",
        "status": "unknown",
        "httpStatus": None,
    }
    if not entry["origin"] or entry["deployment"] == "pending":
        return dict(result, status="pending")
    opener = opener or urllib.request.build_opener(NoRedirect())
    request = urllib.request.Request(
        entry["origin"] + SCAN_API_PATH,
        headers={
            "User-Agent": "Barrels-Availability/1",
            "Authorization": f"Bearer {SCAN_API_PROBE_SECRET}",
        },
    )
    try:
        with opener.open(request, timeout=10) as response:
            result.update(status="down", httpStatus=response.status)
    except urllib.error.HTTPError as error:
        result.update(
            status="up" if error.code == 401 else "down", httpStatus=error.code
        )
    except (OSError, ValueError, urllib.error.URLError):  # fmt: skip
        result["status"] = "down"
    return result


CONTRACT_APP_PREFIX = "api-contract-"


def check_contract(api_service, environment, run=None):
    """The signed-in contract subset, one target per check; [] when not configured."""
    entry = api_service["environments"][environment]
    if not entry["origin"] or entry["deployment"] == "pending":
        return []
    if run is None:
        from contract import probe_results as run
    return run(entry["origin"], environment)


def maintenance_window(maintenance, app):
    """An API maintenance window also covers the API's contract targets."""
    window = maintenance.get(app)
    if window is None and app.startswith(CONTRACT_APP_PREFIX):
        window = maintenance.get("api")
    return window


WINDOW = 12  # last 12 checks: 60 minutes at the runner's 5-minute timer
OPEN_DOWN_SHARE = 6  # half of a full window down opens an incident
QUIET_UPS = 4  # recovery needs this many successes in a row...
CLOSE_MAX_DOWN = 3  # ...and at most this many failures left in the window


def transition(previous, status):
    """Open on two consecutive failures or on a flapping window; close only when quiet.

    Based on the duty-cycle rule in wmo-raf/wis2watch
    docs/adr/0002-alert-on-duty-cycle-not-instantaneous-state.md (MIT): alert on
    the share of time down, not on each drop and recovery, so a flapping
    connection sends one opening message instead of one per cycle.
    """
    previous = previous or {"failures": 0, "incident": False, "history": []}
    if status not in {"up", "down"}:
        return previous, None
    failures = previous["failures"] + 1 if status == "down" else 0
    history = (list(previous.get("history", [])) + [status == "down"])[-WINDOW:]
    downs = sum(history)
    incident = previous["incident"]
    event = None
    flapping = len(history) == WINDOW and downs >= OPEN_DOWN_SHARE
    if (failures >= 2 or flapping) and not incident:
        incident, event = True, "opened"
    elif incident and status == "up":
        quiet = len(history) >= QUIET_UPS and not any(history[-QUIET_UPS:])
        if quiet and downs <= CLOSE_MAX_DOWN:
            incident, event = False, "recovered"
    return {
        "failures": min(failures, 2),
        "incident": incident,
        "history": history,
    }, event


def ping(url):
    # Heartbeat tokens are credentials: never print URL or response/error content.
    from urllib.parse import urlsplit

    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.hostname
        not in {"uptime.betterstack.com", "incidents.betterstack.com"}
        or not parsed.path.startswith("/api/v1/heartbeat/")
        or parsed.query
        or parsed.username
    ):
        raise ValueError("Unsupported heartbeat endpoint")
    with urllib.request.build_opener(NoRedirect()).open(url, timeout=10) as response:
        if response.status != 200:
            raise ValueError("Heartbeat rejected")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--environment", choices=["development", "staging", "production"], required=True
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    args = parser.parse_args()
    catalogue = json.loads(CATALOGUE.read_text())
    api_service = next(s for s in catalogue["services"] if s["id"] == "api")
    with ThreadPoolExecutor(max_workers=4) as executor:
        # Sequential inside, so it runs beside the catalogue checks.
        contract = executor.submit(check_contract, api_service, args.environment)
        results = list(
            executor.map(
                lambda service: check(service, args.environment), catalogue["services"]
            )
        )
        results.append(check_scan_api(api_service, args.environment))
        results.extend(contract.result())
    previous = json.loads(args.state.read_text()) if args.state.exists() else {}
    maintenance = json.loads(os.environ.get("PROBE_MAINTENANCE", "{}"))
    now = datetime.now(timezone.utc)
    for result in results:
        window = maintenance_window(maintenance, result["app"])
        if window and datetime.fromisoformat(
            window["start"]
        ) <= now < datetime.fromisoformat(window["end"]):
            result["status"] = "maintenance"
    state, transitions = {}, []
    for result in results:
        key = f"{args.environment}/{result['app']}"
        state[key], event = transition(previous.get(key), result["status"])
        for field in ("episode", "providerId", "delivery"):
            if field in previous.get(key, {}):
                state[key][field] = previous[key][field]
        if state[key]["incident"] and (
            not state[key].get("episode") or state[key].get("delivery") == "resolved"
        ):
            # Preserve an unresolved provider episode across a brief recovery.
            # Also adopt failures recorded by the older local-only runner.
            state[key].update(episode=uuid4().hex, delivery="pending")
            state[key].pop("providerId", None)
        if event:
            transitions.append(
                {"app": result["app"], "owner": result["owner"], "event": event}
            )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.state.parent.mkdir(parents=True, exist_ok=True)

    # Caller uses distinct paths per environment. Replace atomically.
    def persist():
        temporary = args.state.with_suffix(".tmp")
        temporary.write_text(json.dumps(state))
        temporary.replace(args.state)

    persist()
    incident_delivery = True
    incidents_enabled = os.environ.get("PROBE_INCIDENTS_ENABLED") == "true"
    if incidents_enabled:
        from incidents import reconcile

        for result in results:
            key = f"{args.environment}/{result['app']}"
            if result["status"] not in {"up", "down"} or not state[key].get("episode"):
                continue
            try:
                incident_delivery = (
                    reconcile(state[key], args.environment, result["app"], persist)
                    and incident_delivery
                )
            except (OSError, ValueError, KeyError):  # fmt: skip
                incident_delivery = False
        persist()
    # This path contains only this runner's new governed journal; never legacy data.
    from journal import compact

    records = (
        [json.loads(line) for line in args.output.read_text().splitlines()]
        if args.output.exists()
        else []
    )
    records.append({"results": results, "transitions": transitions})
    retained = [
        json.dumps(record) for record in compact(records, datetime.now(timezone.utc))
    ]
    journal = args.output.with_suffix(".tmp")
    journal.write_text("\n".join(retained) + "\n")
    journal.replace(args.output)
    print(json.dumps({"results": results, "transitions": transitions}))
    # A failed target must never be hidden by an overall successful heartbeat.
    checked = [
        r
        for r in results
        if r["status"]
        not in {"pending", "protection-only-unverified", "maintenance", "access-gated"}
    ]
    healthy = bool(checked) and all(r["status"] == "up" for r in checked)
    url = os.environ.get("PROBE_HEARTBEAT_URL")
    # With per-target incidents enabled, the heartbeat means runner + delivery health.
    successful = (
        any(r["status"] in {"up", "down", "maintenance"} for r in results)
        and incident_delivery
        if incidents_enabled
        else healthy
    )
    if successful and url:
        ping(url)
    return 0 if successful else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, TypeError):  # fmt: skip
        raise SystemExit(
            "Probe execution or monitoring delivery failed; no credential-bearing endpoint was logged."
        ) from None
