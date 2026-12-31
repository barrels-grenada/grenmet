#!/usr/bin/env python3
"""Collect one environment's daily, aggregate-only monitoring receipt on its droplet.

Runs from `.github/workflows/monitoring-daily.yml` on the environment's own
self-hosted runner, so it reaches the private database and Redis containers
directly. Every source is read-only:

- eRegister and WIS2 sends: the same fixed `BEGIN READ ONLY` aggregate query as
  `scripts/agents/audit-operations.py`, as a dedicated read-only role.
- Worker jobs and notification sweeps: one `HGETALL` of the previous full UTC
  day's job-counter hash.
- Backups: each kind's `latest-success.json` marker with a read-only Spaces key.
  A throwaway environment that declares no backup kinds reports backups as not
  applicable; production never can (issue #648).
- Secrets: owner-maintained expiry dates (no names, no values).
- Sentry: counts of new and regressed issues through a read-only API token.

The receipt holds counts and fixed failure categories only. It never contains
command output, credentials, identifiers, issue titles or personal data.

Runs on the droplet's system `python3` with the standard library only; keep it
free of syntax newer than Python 3.11.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# Share the WSL collector's SQL, parsers and private writer, and the backup
# marker rules, so both paths count exactly the same things.
ops = _load("audit_operations", ROOT / "scripts/agents/audit-operations.py")
backup_age = _load("check_backup_age", ROOT / "scripts/production/check-backup-age.py")
restore_drill = _load("restore_drill", ROOT / "scripts/production/restore-drill.py")
Unavailable = ops.Unavailable

# `dumps`: the nightly Database Backup dumps (backup-database.yml), the only
# production backup that runs on a schedule. `core` reads a marker that only
# `core.sh backup` writes, by hand (#3403). Every database that workflow dumps.
DUMP_DATABASES = (*restore_drill.DAILY_REQUIRED, "gms_cms")
DUMP_MAX_AGE_HOURS = 24
# The backup job and this check use the same clock, so no real dump is further ahead.
DUMP_MAX_AHEAD = timedelta(minutes=5)
# The storage's own upload time, after the time in the name: the backup job ends within
# 30 minutes (backup-database.yml). A later one means that the file was replaced.
DUMP_UPLOADED_WITHIN = timedelta(hours=1)
# The smallest real dump was 40 KB on 21 December 2026; an empty database makes about 1 KB.
DUMP_MIN_BYTES = 10_000
# `pitr` asks the database container whether point-in-time recovery works (#2195).
EXTRA_BACKUP_KINDS = frozenset({"dumps", "pitr"})
PITR_HEALTH_CHECK = "/opt/grenmet/pitr/pitr-health.sh"
PITR_CHECK_SECONDS = 120

SOURCES = (
    "sentry",
    "eregister-sends",
    "wis2-sends",
    "worker-jobs",
    "notification-sweeps",
    "secrets",
    "backups",
)
COMPOSE_PROJECTS = {"staging": "grenmet-staging", "production": "grenmet"}
# Environments that may run without backups (owner decision, 5 December 2026,
# issue #648: staging is throwaway and has no backup bucket). An allow-list, so
# production, and any environment added later, must declare its backup kinds.
# `scripts/agents/audit-daily.mjs` holds the matching list for the merge.
BACKUPS_OPTIONAL = frozenset({"staging"})
ROLE = re.compile(r"[a-z_][a-z0-9_]{0,62}")
SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,49}")
BUCKET = re.compile(r"[a-z0-9][a-z0-9.-]{1,62}")
CONTAINER = re.compile(r"[0-9a-f]{12,64}")
REDIS_FIELD = re.compile(r"[a-z_][a-z0-9_]{0,63}\|(completed|failed)")
# Exact host allow-lists, matched after lower-casing; never a suffix test.
SPACES_HOST = re.compile(r"[a-z0-9-]+\.digitaloceanspaces\.com")
SENTRY_HOST = re.compile(r"([a-z0-9-]+\.)*sentry\.io")
MAX_RESPONSE_BYTES = 1_000_000
# What check_marker raises for a stale, incomplete or malformed marker. A named
# tuple keeps this file valid on the droplet's system Python (older than 3.14).
MARKER_ERRORS = (KeyError, IndexError, TypeError, ValueError, AttributeError)
# Anything else a source can raise; recorded as "collector error" for that source.
# RecursionError: JSON that is nested too deeply.
SOURCE_ERRORS = (
    *MARKER_ERRORS,
    OSError,
    RecursionError,
    subprocess.SubprocessError,
)
SENTRY_QUERIES = (
    # New in the last day, then regressed and still seen in the last day.
    "is:unresolved firstSeen:-24h",
    "is:unresolved is:regressed lastSeen:-24h",
)


class NotApplicable(Exception):
    """A source this environment is deliberately not checked for; never a pass."""


Runner = Callable[..., Any]
Fetch = Callable[[str, str], Any]


def https_origin(raw: str, host: re.Pattern[str]) -> str:
    """`https://<host>` for a bare HTTPS origin whose host matches exactly."""
    if not raw or "\\" in raw or any(ch.isspace() or ord(ch) < 32 for ch in raw):
        raise ValueError("address invalid")
    parts = urllib.parse.urlsplit(raw)
    hostname = (parts.hostname or "").lower()
    if (
        parts.scheme != "https"
        or parts.username
        or parts.password
        or parts.port is not None
        or parts.path not in {"", "/"}
        or parts.query
        or parts.fragment
        or not host.fullmatch(hostname)
    ):
        raise ValueError("address invalid")
    return f"https://{hostname}"


def deploy_config(environment: str) -> dict[str, str]:
    """Committed, non-secret deploy settings (database names) for the environment."""
    path = ROOT / f"infra/docker/{environment}.env"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        raise Unavailable("deploy configuration unavailable") from exc
    return dict(
        line.split("=", 1)
        for line in lines
        if line and not line.startswith("#") and "=" in line
    )


def docker_env(env: dict[str, str]) -> dict[str, str]:
    """The docker CLI never needs the job's tokens or keys."""
    keep = ("PATH", "HOME", "LANG", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT")
    return {name: env[name] for name in keep if env.get(name)}


def compose_container(
    environment: str, service: str, env: dict[str, str], runner: Runner
) -> str:
    result = runner(
        [
            "docker",
            "ps",
            "-q",
            "--no-trunc",
            "--filter",
            f"label=com.docker.compose.project={COMPOSE_PROJECTS[environment]}",
            "--filter",
            f"label=com.docker.compose.service={service}",
        ],
        env=docker_env(env),
    )
    ids = result.stdout.split() if result.returncode == 0 else []
    if len(ids) != 1 or not CONTAINER.fullmatch(ids[0]):
        raise Unavailable(f"{service} container unavailable")
    return ids[0]


def send_failures(
    environment: str, target: str, env: dict[str, str], runner: Runner
) -> int:
    role = env.get("MONITORING_DB_ROLE") or "grenmet_monitor"
    if not ROLE.fullmatch(role):
        raise Unavailable("database role name invalid")
    # `eregister_send` is created by the main API migrations, so it lives in the
    # app database (POSTGRES_DB), not the separate eRegister database.
    database = deploy_config(environment).get("POSTGRES_DB", "")
    if not ROLE.fullmatch(database):
        raise Unavailable("app database name unavailable")
    container = compose_container(environment, "db", env, runner)
    # The local socket inside the container authenticates the read-only role;
    # the role has no password, so it cannot log in over the network.
    result = runner(
        [
            "docker",
            "exec",
            "-i",
            container,
            "psql",
            "--quiet",
            "--no-psqlrc",
            "--set",
            "ON_ERROR_STOP=1",
            "--no-align",
            "--tuples-only",
            "--field-separator=,",
            "--username",
            role,
            "--dbname",
            database,
        ],
        input_text=ops.send_sql(target),
        env=docker_env(env),
    )
    return ops.parse_send_counts(result)


def job_counters(
    environment: str, env: dict[str, str], runner: Runner, now: datetime
) -> dict[str, int]:
    day = (now - timedelta(days=1)).strftime("%Y-%m-%d")
    key = f"telemetry:v1:{environment}:jobs:{day}"
    container = compose_container(environment, "redis", env, runner)
    result = runner(
        ["docker", "exec", container, "redis-cli", "--raw", "-n", "0", "HGETALL", key],
        env=docker_env(env),
    )
    if result.returncode != 0:
        raise Unavailable("telemetry counters unavailable")
    lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    if not lines:
        raise Unavailable("telemetry job coverage incomplete")
    if len(lines) % 2:
        raise Unavailable("telemetry counters response invalid")
    jobs: dict[str, int] = {}
    for field, value in zip(lines[::2], lines[1::2], strict=True):
        if not REDIS_FIELD.fullmatch(field) or not value.isdigit():
            raise Unavailable("telemetry counters response invalid")
        jobs[field] = int(value)
    return jobs


def backup_storage(env: dict[str, str]) -> tuple[str, str, dict[str, str]]:
    """(bucket, endpoint, environment for the `aws` command)."""
    bucket = env.get("MONITORING_SPACES_BUCKET", "")
    try:
        endpoint = https_origin(env.get("MONITORING_SPACES_ENDPOINT", ""), SPACES_HOST)
    except ValueError as exc:
        raise Unavailable("backup storage config unavailable") from exc
    if not BUCKET.fullmatch(bucket):
        raise Unavailable("backup storage config unavailable")
    if not (
        env.get("MONITORING_SPACES_KEY_ID") and env.get("MONITORING_SPACES_SECRET_KEY")
    ):
        raise Unavailable("backup read credentials unavailable")
    aws_env = {
        "PATH": env.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": env.get("RUNNER_TEMP") or env.get("HOME", "/tmp"),
        "LANG": "C.UTF-8",
        "AWS_ACCESS_KEY_ID": env["MONITORING_SPACES_KEY_ID"],
        "AWS_SECRET_ACCESS_KEY": env["MONITORING_SPACES_SECRET_KEY"],
        "AWS_DEFAULT_REGION": env.get("MONITORING_SPACES_REGION") or "us-east-1",
        "AWS_EC2_METADATA_DISABLED": "true",
    }
    return bucket, endpoint, aws_env


def upload_time(text: str) -> datetime:
    """The storage's time for an object; ValueError without a time zone."""
    received = datetime.fromisoformat(text.replace("Z", "+00:00"))
    if received.tzinfo is None:
        raise ValueError("no time zone")
    return received


def dump_files(
    environment: str, env: dict[str, str], runner: Runner, now: datetime
) -> dict[str, tuple[int, datetime]]:
    """{object key: (bytes, upload time)} of the day folders `<environment>/YYYY/MM/DD/`.

    An unreadable listing is a gap (Unavailable), never a pass or a failure.
    """
    bucket, endpoint, aws_env = backup_storage(env)
    files: dict[str, tuple[int, datetime]] = {}
    # Tomorrow's folder too: a dump put there would count as fresh once its day comes.
    for offset in range(-1, 3):
        day = (now - timedelta(days=offset)).strftime("%Y/%m/%d")
        result = runner(
            [
                "aws",
                "s3api",
                "list-objects-v2",
                "--bucket",
                bucket,
                "--prefix",
                f"{environment}/{day}/",
                "--query",
                "Contents[].[Key,Size,LastModified]",
                "--output",
                "json",
                "--endpoint-url",
                endpoint,
            ],
            env=aws_env,
        )
        if result.returncode != 0 or len(result.stdout) > MAX_RESPONSE_BYTES:
            raise Unavailable("backup marker unavailable")
        try:
            found = json.loads(result.stdout or "null")
            if found is not None and not isinstance(found, list):
                raise ValueError("not a list")
            for key, size, received in found or []:
                if not isinstance(key, str) or type(size) is not int:
                    raise ValueError("not a file name and a size")
                files[key] = (size, upload_time(received))
        except (AttributeError, TypeError, ValueError) as exc:
            raise Unavailable("backup marker invalid") from exc
    return files


def dump_failures(
    environment: str, env: dict[str, str], runner: Runner, now: datetime
) -> int:
    """0 when every database has a recent, encrypted dump of a believable size, else 1.

    Any unencrypted file is a failure as well, and any dump that is dated in the future or
    that the storage did not receive when its name says.
    """
    files = dump_files(environment, env, runner, now)
    # Only the nightly job writes to these folders. A storage console can add an empty
    # object for the folder itself, with a name that ends in a slash.
    if any(
        not key.endswith(".age")
        for key, (size, _) in files.items()
        if size or not key.endswith("/")
    ):
        return 1
    latest = now + DUMP_MAX_AHEAD
    try:
        dumps = [
            (parsed, key)
            for key in files
            if (parsed := restore_drill.parse_daily_key(key))
        ]
        # Dated by its name or by its folder: the job files a dump under the day it
        # uploads it.
        if any(
            taken > latest or "/".join(key.split("/")[1:4]) > f"{latest:%Y/%m/%d}"
            for (_, taken), key in dumps
        ):
            return 1
        if not all(
            -DUMP_MAX_AHEAD <= files[key][1] - taken <= DUMP_UPLOADED_WITHIN
            for (_, taken), key in dumps
        ):
            return 1
        newest = restore_drill.discover_daily(
            files, now, required=DUMP_DATABASES, max_age_hours=DUMP_MAX_AGE_HOURS
        )
    except ValueError:
        return 1
    return int(
        any(
            files[key][0] < DUMP_MIN_BYTES
            for name, key in newest
            if name in DUMP_DATABASES
        )
    )


def recovery_failures(environment: str, env: dict[str, str], runner: Runner) -> int:
    """0 when the health check in the db container passes, else 1.

    No answer is a failure, not a gap: a deploy that dropped recovery takes the script
    away too, and a gap in one environment hides the other's result in the merge.
    """
    try:
        container = compose_container(environment, "db", env, runner)
        result = runner(
            ["docker", "exec", "-u", "postgres", container, "sh", PITR_HEALTH_CHECK],
            env=docker_env(env),
            timeout=PITR_CHECK_SECONDS,
        )
    except (Unavailable, ValueError):  # ValueError: output that is not text
        return 1
    return int(result.returncode != 0)


def marker_failures(
    environment: str, kind: str, env: dict[str, str], runner: Runner, now: datetime
) -> int:
    """0 when the kind's `latest-success.json` is fresh and complete, else 1."""
    bucket, endpoint, aws_env = backup_storage(env)
    result = runner(
        [
            "aws",
            "s3",
            "cp",
            f"s3://{bucket}/{environment}/{kind}/latest-success.json",
            "-",
            "--endpoint-url",
            endpoint,
            "--only-show-errors",
        ],
        env=aws_env,
    )
    if result.returncode != 0 or len(result.stdout) > MAX_RESPONSE_BYTES:
        raise Unavailable("backup marker unavailable")
    try:
        marker = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise Unavailable("backup marker invalid") from exc
    try:
        backup_age.check_marker(marker, environment, kind, now)
    except MARKER_ERRORS:
        # A readable marker that is stale or incomplete is a real failure.
        return 1
    return 0


def backup_failures(
    environment: str, env: dict[str, str], runner: Runner, now: datetime
) -> int:
    kinds = [kind.strip() for kind in env.get("MONITORING_BACKUP_KINDS", "").split(",")]
    kinds = [kind for kind in kinds if kind]
    if not kinds:
        if environment in BACKUPS_OPTIONAL:
            raise NotApplicable("no backup kinds declared")
        raise Unavailable(f"backup kinds required in {environment}")
    if len(set(kinds)) != len(kinds) or any(
        kind not in ops.BACKUP_KINDS | EXTRA_BACKUP_KINDS for kind in kinds
    ):
        raise Unavailable("backup coverage config unavailable")
    failures, gap = 0, None
    for kind in kinds:
        try:
            if kind == "pitr":
                failures += recovery_failures(environment, env, runner)
            elif kind == "dumps":
                failures += dump_failures(environment, env, runner, now)
            else:
                failures += marker_failures(environment, kind, env, runner, now)
        except (Unavailable, *SOURCE_ERRORS) as exc:
            gap = gap or exc
    # A kind that cannot be read must not hide the failure of another.
    if gap and not failures:
        raise gap
    return failures


def secret_failures(env: dict[str, str], now: datetime) -> int:
    raw = env.get("MONITORING_SECRET_EXPIRY_DATES", "")
    return ops.expiring_count([d.strip() for d in raw.split(",") if d.strip()], now)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def sentry_fetch(url: str, token: str) -> Any:
    request = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "grenmet-monitoring"},
    )
    # Never forwarded if a response tries to redirect elsewhere.
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=15) as response:
            if response.status != 200:
                raise Unavailable("Sentry API unavailable")
            body = response.read(MAX_RESPONSE_BYTES + 1)
    except (urllib.error.URLError, OSError, ValueError) as exc:
        raise Unavailable("Sentry API unavailable") from exc
    if len(body) > MAX_RESPONSE_BYTES:
        raise Unavailable("Sentry API response too large")
    try:
        return json.loads(body)
    except json.JSONDecodeError as exc:
        raise Unavailable("Sentry API response invalid") from exc


def sentry_failures(env: dict[str, str], fetch: Fetch = sentry_fetch) -> int:
    org = env.get("MONITORING_SENTRY_ORG", "")
    project = env.get("MONITORING_SENTRY_PROJECT", "")
    token = env.get("MONITORING_SENTRY_TOKEN", "")
    if not (SLUG.fullmatch(org) and SLUG.fullmatch(project)):
        raise Unavailable("Sentry organisation or project unavailable")
    if not token:
        raise Unavailable("Sentry read token unavailable")
    try:
        origin = https_origin(
            env.get("MONITORING_SENTRY_URL") or "https://sentry.io", SENTRY_HOST
        )
    except ValueError as exc:
        raise Unavailable("Sentry API address invalid") from exc
    details = fetch(f"{origin}/api/0/projects/{org}/{project}/", token)
    project_id = str(details.get("id", "")) if isinstance(details, dict) else ""
    if not project_id.isdigit():
        raise Unavailable("Sentry project unavailable")
    issues: set[str] = set()
    for query in SENTRY_QUERIES:
        params = urllib.parse.urlencode(
            {"project": project_id, "query": query, "statsPeriod": "14d", "limit": 100}
        )
        page = fetch(f"{origin}/api/0/organizations/{org}/issues/?{params}", token)
        if not isinstance(page, list):
            raise Unavailable("Sentry API response invalid")
        for item in page:
            issue_id = str(item.get("id", "")) if isinstance(item, dict) else ""
            if not issue_id.isdigit():
                raise Unavailable("Sentry API response invalid")
            # Only the opaque numeric ID is kept, to de-duplicate the two queries.
            issues.add(issue_id)
    return len(issues)


def collect_source(
    source: str,
    environment: str,
    env: dict[str, str],
    runner: Runner,
    fetch: Fetch,
    now: datetime,
) -> int:
    if source == "sentry":
        return sentry_failures(env, fetch)
    if source in ops.TARGETS:
        return send_failures(environment, ops.TARGETS[source], env, runner)
    if source in {"worker-jobs", "notification-sweeps"}:
        return ops.job_failures(source, job_counters(environment, env, runner, now))
    if source == "backups":
        return backup_failures(environment, env, runner, now)
    if source == "secrets":
        return secret_failures(env, now)
    raise Unavailable("unsupported source")


def collect(
    environment: str,
    env: dict[str, str],
    runner: Runner = ops.run_command,
    fetch: Fetch = sentry_fetch,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(UTC)
    sources: dict[str, dict[str, Any]] = {}
    for source in SOURCES:
        try:
            failures = collect_source(source, environment, env, runner, fetch, now)
            if (
                isinstance(failures, bool)
                or not isinstance(failures, int)
                or failures < 0
            ):
                raise Unavailable("aggregate result incomplete")
            sources[source] = {"complete": True, "failures": failures}
        except NotApplicable as exc:
            # Explicit and distinct from a gap: the publish job skips this half
            # only for the sources and environments on its own allow-list.
            sources[source] = {
                "complete": False,
                "notApplicable": True,
                "reason": str(exc),
            }
        except Unavailable as exc:
            # Fixed category strings only; never command output or values.
            sources[source] = {"complete": False, "reason": str(exc)}
        except SOURCE_ERRORS:
            # One broken source must not hide the rest; the reason stays fixed.
            sources[source] = {"complete": False, "reason": "collector error"}
    return {
        "version": 1,
        "environment": environment,
        "observedAt": now.isoformat(),
        "sources": sources,
    }


def summary(receipt: dict[str, Any]) -> str:
    rows = [
        f"### Daily monitoring receipt: {receipt['environment']}",
        "",
        "| Source | Complete | Failures | Reason |",
        "| --- | --- | --- | --- |",
    ]
    for source, item in receipt["sources"].items():
        state = "yes" if item["complete"] else "no"
        if item.get("notApplicable"):
            state = "not applicable"
        rows.append(
            f"| {source} | {state} "
            f"| {item.get('failures', '')} | {item.get('reason', '')} |"
        )
    return "\n".join(rows) + "\n"


def main(
    argv: list[str] | None = None,
    runner: Runner = ops.run_command,
    fetch: Fetch = sentry_fetch,
) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--environment", choices=tuple(COMPOSE_PROJECTS), required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--summary", type=Path)
    args = parser.parse_args(argv)
    receipt = collect(args.environment, dict(os.environ), runner, fetch)
    try:
        ops.write_private_json(args.output, receipt)
        if args.summary:
            with args.summary.open("a", encoding="utf-8") as stream:
                stream.write(summary(receipt))
    except OSError:
        sys.stderr.write("Daily monitoring receipt could not be written.\n")
        return 2
    complete = sum(item["complete"] for item in receipt["sources"].values())
    skipped = sum(
        bool(item.get("notApplicable")) for item in receipt["sources"].values()
    )
    sys.stdout.write(
        f"Daily monitoring receipt written: {complete}/{len(SOURCES)} sources complete"
        + (f", {skipped} not applicable" if skipped else "")
        + ".\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
