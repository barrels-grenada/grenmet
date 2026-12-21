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

import http.client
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
    except (OSError, ValueError, RuntimeError, LookupError, TypeError, AttributeError, http.client.HTTPException, subprocess.SubprocessError) as error:  # fmt: skip
        return f"unreachable: {type(error).__name__}"


def valid_entry(entry):
    return (
        isinstance(entry, dict)
        and type(entry.get("failures")) is int
        and entry["failures"] >= 0
        and type(entry.get("alerted", False)) is bool
        and type(entry.get("recovery_pending", False)) is bool
    )


def load_state(path):
    """Saved state, or an empty one when the file is missing or not valid."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, RuntimeError):  # fmt: skip
        return {}
    if not isinstance(data, dict) or not all(
        isinstance(k, str) and valid_entry(v) for k, v in data.items()
    ):
        return {}
    return data


def save_state(path, state):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(state, sort_keys=True), encoding="utf-8")
    temp.replace(target)


def step(entry, reason):
    """Advance one target's state. Returns (new entry, alert kind or None).

    A recovery whose alert could not be sent stays `recovery_pending`; a new outage
    drops it, because the next down alert tells the story.
    """
    failures = entry.get("failures", 0)
    alerted = entry.get("alerted", False)
    pending = entry.get("recovery_pending", False)
    if reason is None:
        kind = "recovered" if alerted or pending else None
        return {
            "failures": 0,
            "alerted": False,
            "recovery_pending": kind is not None,
        }, kind
    failures += 1
    entry = {"failures": failures, "alerted": alerted, "recovery_pending": False}
    if failures >= ALERT_AFTER and not alerted:
        return entry, "down"
    return entry, None


def post_alert(text, run):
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


def send_alert(text, run=subprocess.run):
    """Post the alert; a missing gh or a timeout is a failed send, not a crash."""
    try:
        return post_alert(text, run)
    except (OSError, subprocess.SubprocessError) as error:  # fmt: skip
        print(f"alert not sent: {type(error).__name__}")
        return False


def alert_text(changes, host):
    """One comment for every target whose state changed this run."""
    lines = []
    for kind, name, reason, failures in changes:
        if kind == "down":
            lines.append(f"- DOWN {name}: failed {failures} checks in a row ({reason})")
        else:
            lines.append(f"- RECOVERED {name}: answers again")
    return (
        f"Weather servers on {host}:\n\n"
        + "\n".join(lines)
        + "\n\nSee docs/operations/weather-marcus100.md."
    )


def run_all(
    env, state_path, host, fetch=http_fetch, docker=docker_health, alert=send_alert
):
    """Returns 0 healthy, 1 a target failed, 2 an alert was due but not sent."""
    state = load_state(state_path)
    failed = 0
    changes = []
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
            changes.append((kind, name, reason, entry["failures"]))
        state[name] = entry
    undelivered = False
    if changes:
        sent = alert(alert_text(changes, host))
        print(f"alert for {len(changes)} target(s): {'sent' if sent else 'not sent'}")
        undelivered = not sent
        for kind, name, _reason, _failures in changes:
            # Unsent alerts stay due: a down target is not marked alerted, a
            # recovery stays pending, and the next run tries again.
            if sent and kind == "down":
                state[name]["alerted"] = True
            elif sent:
                state[name]["recovery_pending"] = False
    save_state(state_path, state)
    if undelivered:
        return 2
    return 1 if failed else 0


def main():
    state_dir = os.environ.get(
        "WEATHER_HEALTH_STATE_DIR", "/var/lib/grenmet-weather-health"
    )
    return run_all(os.environ, Path(state_dir) / "state.json", socket.gethostname())


if __name__ == "__main__":
    sys.exit(main())
