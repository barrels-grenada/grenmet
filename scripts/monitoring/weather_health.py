#!/usr/bin/env python3
"""Scheduled health check for the weather servers on marcus100 (#4083).

Checks SURFACE and the local wis2box on loopback, the wis2box Elasticsearch
container, and (optionally) the public staging names. Standard library only.

* Each HTTP call has a hard timeout (TIMEOUT_SECONDS). A reply slower than
  SLOW_SECONDS counts as a failure even when it is correct.
* The reply must be the expected one, not just a 200: SURFACE must say
  {"status":"ready"}, wis2box must return a JSON collections list.
* Redirects are never followed: a redirect (for example to the Access login)
  is a wrong answer, never a pass.
* State is kept per target in STATE_DIR/state.json. An alert goes out on the
  second failure in a row, once, and once more on recovery. A target that stays
  down is quiet after the first alert.
* The alert goes where the other factory checks alert: a comment on the open
  `factory-landed` issue (the owner's phone follows it), through `gh`, with
  GH_TOKEN read from the unit's EnvironmentFile. No value is stored here.

Exit status: 0 when every target is healthy, 1 when any target failed this run.
"""

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

TIMEOUT_SECONDS = 10.0
SLOW_SECONDS = 5.0
ALERT_AFTER = 2
REPO = "barrels-grenada/grenmet"
LOCAL_SURFACE = "http://127.0.0.1:8081/health/ready/"
LOCAL_WIS2BOX = "http://127.0.0.1:8082/oapi/collections"
SURFACE_LOCAL_HOST = "surface.barrels.gd"
ELASTICSEARCH = "elasticsearch"
ACCESS_DOMAIN = "staging.barrels.gd"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def expect_surface(body):
    try:
        data = json.loads(body)
    except ValueError:
        return "reply is not JSON"
    if isinstance(data, dict) and data.get("status") == "ready":
        return None
    return 'reply is not {"status":"ready"}'


def expect_collections(body):
    try:
        data = json.loads(body)
    except ValueError:
        return "reply is not JSON"
    if isinstance(data, dict) and isinstance(data.get("collections"), list):
        return None
    return "reply has no collections list"


def http_fetch(url, headers, timeout=TIMEOUT_SECONDS):
    """Return (status, body, seconds). Raises OSError on refusal or timeout."""
    opener = urllib.request.build_opener(NoRedirect)
    request = urllib.request.Request(url, headers=headers)
    started = time.monotonic()
    try:
        with opener.open(request, timeout=timeout) as response:
            return (
                response.status,
                response.read(1_000_000).decode("utf-8", "replace"),
                time.monotonic() - started,
            )
    except urllib.error.HTTPError as error:
        error.close()
        return error.code, "", time.monotonic() - started


def docker_health(name):
    done = subprocess.run(
        ["docker", "inspect", "-f", "{{.State.Health.Status}}", name],
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
        check=False,
    )
    return done.returncode, done.stdout.strip()


def access_headers(env):
    client_id = env.get("PROBE_ACCESS_CLIENT_ID", "")
    secret = env.get("PROBE_ACCESS_CLIENT_SECRET", "")
    if client_id and secret:
        return {
            "CF-Access-Client-Id": client_id,
            "CF-Access-Client-Secret": secret,
        }
    return {}


def is_staging_https(url):
    parsed = urllib.parse.urlsplit(url)
    host = parsed.hostname or ""
    return parsed.scheme == "https" and (
        host == ACCESS_DOMAIN or host.endswith("." + ACCESS_DOMAIN)
    )


def build_targets(env):
    """Target list: (name, kind, url, headers, expect). Public only when asked."""
    targets = [
        (
            "surface-local",
            "http",
            LOCAL_SURFACE,
            {"Host": SURFACE_LOCAL_HOST},
            expect_surface,
        ),
        ("wis2box-local", "http", LOCAL_WIS2BOX, {}, expect_collections),
        ("elasticsearch", "docker", ELASTICSEARCH, {}, None),
    ]
    if env.get("WEATHER_HEALTH_PUBLIC") == "staging":
        token = access_headers(env)
        for name, host, path, expect in (
            ("surface-staging", "surface", "/health/ready/", expect_surface),
            ("wis2box-staging", "wis2box", "/oapi/collections", expect_collections),
        ):
            url = f"https://{host}.{ACCESS_DOMAIN}{path}"
            # The service token goes to the staging domain only, never anywhere else.
            headers = dict(token) if is_staging_https(url) else {}
            targets.append((name, "http", url, headers, expect))
    return targets


def run_check(target, fetch=http_fetch, docker=docker_health):
    """Return None when healthy, else a short reason. Never raises."""
    _name, kind, url, headers, expect = target
    try:
        if kind == "docker":
            code, status = docker(url)
            if code != 0:
                return "docker inspect failed"
            return (
                None if status == "healthy" else f"container is {status or 'unknown'}"
            )
        status, body, seconds = fetch(url, headers)
        if status != 200:
            return f"HTTP {status}"
        wrong = expect(body)
        if wrong:
            return wrong
        if seconds > SLOW_SECONDS:
            return f"slow: {seconds:.1f}s (limit {SLOW_SECONDS:.0f}s)"
        return None
    except (TimeoutError, subprocess.TimeoutExpired):  # fmt: skip
        return f"no answer within {TIMEOUT_SECONDS:.0f}s"
    except (OSError, ValueError) as error:  # fmt: skip
        return f"unreachable: {type(error).__name__}"


def load_state(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):  # fmt: skip
        return {}
    return data if isinstance(data, dict) else {}


def save_state(path, state):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(state, sort_keys=True), encoding="utf-8")
    temp.replace(target)


def step(entry, reason):
    """Advance one target's state. Returns (new entry, alert kind or None)."""
    entry = {
        "failures": int(entry.get("failures", 0)),
        "alerted": bool(entry.get("alerted", False)),
    }
    if reason is None:
        alert = "recovered" if entry["alerted"] else None
        return {"failures": 0, "alerted": False}, alert
    entry["failures"] += 1
    if entry["failures"] >= ALERT_AFTER and not entry["alerted"]:
        return entry, "down"
    return entry, None


def send_alert(text, run=subprocess.run):
    """Comment on the open factory-landed issue. True when it was posted."""
    listed = run(
        [
            "gh",
            "issue",
            "list",
            "--repo",
            REPO,
            "--state",
            "open",
            "--label",
            "factory-landed",
            "--limit",
            "1",
            "--json",
            "number",
            "--jq",
            ".[0].number // empty",
        ],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    number = listed.stdout.strip()
    if listed.returncode != 0 or not number.isdigit():
        print("no open factory-landed issue: no alert sent")
        return False
    done = run(
        ["gh", "issue", "comment", number, "--repo", REPO, "--body-file", "-"],
        input=text,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return done.returncode == 0


def alert_text(kind, name, reason, failures, host):
    if kind == "down":
        return (
            f"Weather server down: {name} on {host} failed {failures} checks in a row "
            f"({reason}). See docs/operations/weather-marcus100.md."
        )
    return f"Weather server recovered: {name} on {host} answers again."


def run_all(
    env, state_path, host, fetch=http_fetch, docker=docker_health, alert=send_alert
):
    state = load_state(state_path)
    failed = 0
    for target in build_targets(env):
        name = target[0]
        reason = run_check(target, fetch, docker)
        entry, kind = step(state.get(name, {}), reason)
        if reason is not None:
            failed += 1
            print(f"FAIL {name}: {reason}")
        else:
            print(f"ok   {name}")
        if kind:
            text = alert_text(kind, name, reason, entry["failures"], host)
            sent = alert(text)
            print(f"alert {kind} {name}: {'sent' if sent else 'not sent, will retry'}")
            # A down alert marks the target alerted only once it was sent; a recovery
            # alert that failed keeps the target alerted, so the next run retries.
            entry["alerted"] = sent if kind == "down" else not sent
        state[name] = entry
    save_state(state_path, state)
    return 1 if failed else 0


def main():
    state_dir = os.environ.get(
        "WEATHER_HEALTH_STATE_DIR", "/var/lib/grenmet-weather-health"
    )
    return run_all(os.environ, Path(state_dir) / "state.json", socket.gethostname())


if __name__ == "__main__":
    sys.exit(main())
