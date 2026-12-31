#!/usr/bin/env python3
"""Timed restore drill (ADR-0021): rebuild every core database from an off-host
backup in a throwaway PostgreSQL container and check it matches the code.

``--pick newest`` (the default) restores the latest backup and requires it to be
fresh and at the code's migration heads. On production that is the newer of the
hand-run core backup and the nightly dumps (issue #3403). ``--pick oldest`` restores
the oldest complete backup set still kept, so the retention window is proven
restorable; it skips incomplete sets and accepts an older migration revision
(issue #1416).

Reads backups only. It never connects to a live database, keeps the restored data
in a tmpfs-backed container with no network and fixed memory, CPU and process limits,
prints table names and row counts but never row contents, and always removes the
container and the downloaded dumps. It fails if one of them cannot be removed.

With --api-check it also starts the release's API image against the restored
databases on an internal Docker network (no route to any other service), requires
the health check and a few authenticated reads to pass, and removes it again.
"""

import argparse
import base64
import builtins
import datetime
import email.utils
import json
import os
import re
import resource
import secrets
import selectors
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

DB_NAME = re.compile(r"[a-zA-Z_][a-zA-Z0-9_]*")
VERSION_TABLE = re.compile(r"(?:[a-z0-9_]+_)?alembic_version")
REVISION = re.compile(r"[0-9A-Za-z_]{1,64}")
WORK_DIRECTORY_PREFIX = "restore-drill-"
WORK_DIRECTORY_NAME = re.compile(WORK_DIRECTORY_PREFIX + r"[a-z0-9_]{8}")
TABLE = re.compile(r"[0-9A-Za-z_]+\.[0-9A-Za-z_]+")
# Lines of ``pg_restore --list --create``, such as "9; 1262 5 DATABASE - app app_user" and
# "8; 1259 7 TABLE public staff app_user": the number of the catalogue (0 for none), the
# kind, the schema, the name and the owner. The list quotes nothing, so a space in a name
# or an owner could hide who the owner is. A line that fits none of these is refused.
LISTED_DATABASE = re.compile(r"\d+; 1262 \d+ DATABASE - \S+ ([0-9A-Za-z_]+)")
LISTED_OBJECT = re.compile(
    r"\d+; [1-9]\d* \d+ "
    r"(?:(AGGREGATE|FUNCTION|PROCEDURE) (\S+) ([^\s()]+\([^()]*\))"
    r"|(COLLATION|DOMAIN|FOREIGN TABLE|MATERIALIZED VIEW|OPERATOR(?: CLASS| FAMILY)?"
    r"|PUBLICATION|SCHEMA|SEQUENCE|STATISTICS|TABLE|TYPE|VIEW) (\S+) (\S+))"
    r" ([0-9A-Za-z_]+)"
)
# These have no owner of their own: the list gives the owner of their table or
# publication, or the login whose later objects a default privilege is about.
LISTED_PART = re.compile(
    r"\d+; [1-9]\d* \d+ (?:(?:CHECK |FK )?CONSTRAINT|DEFAULT|DEFAULT ACL|INDEX|POLICY"
    r"|PUBLICATION TABLE|PUBLICATION TABLES IN SCHEMA|RULE|TRIGGER) .+"
)
# The list leaves the owner of these empty.
LISTED_WITHOUT_OWNER = re.compile(
    r"\d+; [1-9]\d* \d+ (?:EXTENSION - \S+|CAST - CAST \([^()]+\)) "
)
# These are in no catalogue: they say something about an object that has its own line.
LISTED_NOTE = re.compile(
    r"\d+; 0 \d+ (?:ACL|COMMENT|DATABASE PROPERTIES|INDEX ATTACH|MATERIALIZED VIEW DATA"
    r"|ROW SECURITY|SEQUENCE OWNED BY|SEQUENCE SET|TABLE ATTACH|TABLE DATA) .+"
)
LISTED_LINES = (LISTED_DATABASE, LISTED_OBJECT, LISTED_PART, LISTED_WITHOUT_OWNER)
LISTED_LINES += (LISTED_NOTE, re.compile(r"(?:;.*)?"))
# The owner of the schema "public" since PostgreSQL 15. Whoever owns the database is a
# member of it, and so may change what it owns.
DATABASE_OWNER_ROLE = "pg_database_owner"
PLAIN_NAME = re.compile(r"[0-9A-Za-z_]+")
# What the log may repeat of an API container that stopped: a kind of error from this
# list, and a setting that the deploy file, which is public, names as well.
ERROR_KINDS = {
    name
    for name, kind in vars(builtins).items()
    if isinstance(kind, type) and issubclass(kind, Exception)
} | {
    "ArgumentError",  # SQLAlchemy and psycopg
    "DataError",
    "DatabaseError",
    "IntegrityError",
    "InterfaceError",
    "InternalError",
    "NotSupportedError",
    "OperationalError",
    "ProgrammingError",
    "CommandError",  # Alembic
    "SettingsError",  # Pydantic
    "ValidationError",
    "StartupSecretsError",  # the API's own check of its secrets
}
SETTING = re.compile(r"\b[A-Z][A-Z0-9_]{3,}\b")
DEPLOY_FILE = (
    Path(__file__).resolve().parents[2] / "infra/docker/docker-compose.deploy.yml"
)
DEFAULT_MAX_SECONDS = 2 * 60 * 60
DEFAULT_MAX_AGE_HOURS = 24
MIB = 1024 * 1024
# The whole set was 3 MiB on 21 December 2026. To raise it: docs/operations/restore-drill.md.
DEFAULT_MAX_DOWNLOAD_MIB = 512
MAX_MARKER_BYTES = MIB  # a real marker is under 2 KB
MAX_DATABASES = 50  # there are seven
# Choosing and downloading the backup takes seconds; it runs on the production host.
DOWNLOAD_SECONDS = 15 * 60
# From starting the database to the last check; the real one takes a minute or two.
RESTORE_SECONDS = 30 * 60
# Each container ends itself after this, even when the drill was killed.
CONTAINER_SECONDS = RESTORE_SECONDS + 5 * 60
CLEANUP_SECONDS = 60  # for each container or network
STOP_SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT)
# The drill holds a command's output in memory. The longest real one, the list of every
# kept dump, is about 30 KB.
MAX_OUTPUT_BYTES = 4 * MIB
# On everything the drill creates in Docker, so a job can find what its drill left.
DRILL_LABEL = f"gd.barrels.restore-drill={os.environ.get('GITHUB_RUN_ID') or 'local'}"
# Payload CMS tracks its own migrations; it has no Alembic version table.
DEFAULT_NON_ALEMBIC = "cms"
# The scheduled production backup (backup-database.yml) writes one dump per database
# to production/YYYY/MM/DD/<database>_<YYYYMMDD_HHMMSS>.dump.age (encrypted with age
# since #2356; older objects are plain .dump until the lifecycle rule expires them)
# and no marker file.
DAILY_DUMP = re.compile(r"(.+)_(\d{8}_\d{6})\.dump(?:\.age)?")
# Every age file starts with this line (age-encryption.org/v1 format).
AGE_MAGIC = b"age-encryption.org/v1\n"
AGE_X25519 = b"-> X25519 "
DAILY_DAY = re.compile(r"\d{4}/\d{2}/\d{2}")
YEAR_FOLDER = re.compile(r"production/\d{4}/")
# backup-core.py writes <environment>/core/<batch>/<database>.dump, then
# <batch>/success.json only after every upload is verified.
CORE_BATCH = re.compile(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}")
# A core set takes minutes to write; its folder is named when it starts.
MAX_CORE_BACKUP = datetime.timedelta(hours=6)
# Every backup uploaded from this time on is encrypted (#2356). The last plaintext ones
# expire in mid-January 2027; after that only encrypted dumps need to be accepted.
ENCRYPTED_SINCE = datetime.datetime(2026, 12, 14, tzinfo=datetime.UTC)
PICKS = ("newest", "oldest")
# Optional API check (--api-check, ADR-0021 step 4).
DEFAULT_API_TIMEOUT = 300
DEFAULT_MAX_REVISION_SECONDS = 30
REHEARSAL_IMAGE = re.compile(r"[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}")
REHEARSAL_MEMORY = "768m"
API_PORT = 8000
API_PYTHON = "/app/.venv/bin/python"
DEFAULT_MAIN_DATABASE = "app_prod"
# The scheduled drill runs on the production host, so its database gets a share of that
# host and no more. The in-memory disk counts towards the memory. The numbers are worked
# out in docs/operations/restore-drill.md, "Database limits".
DEFAULT_TMPFS_SIZE = "768m"
DEFAULT_MEMORY = "1g"
DATABASE_CPUS = "1"
DATABASE_PIDS = "100"
# The API check's container, on top of the database.
API_MEMORY = "1g"  # as the deploy file gives it
API_CPUS = "0.5"
API_PIDS = "100"
# The only images the drill may run: the core PostgreSQL 18 and PostGIS 18 images the
# repo already pins by digest (ci-api.yml, ci-web.yml, docker-compose*.yml). Keep in
# step with the options of postgres_image in .github/workflows/restore-drill.yml.
DEFAULT_IMAGE = "postgres:18@sha256:b9f6b8ff03b62f3cfd9d9ba3fe56226a9991c79d3fb46fd46536263bf02be553"
ALLOWED_POSTGRES_IMAGES = frozenset(
    {
        DEFAULT_IMAGE,
        "postgis/postgis:18-3.7@sha256:c5d1ba4292ff7b4471ff41cd515c677633797b72cdd2a7bb691cadaab91f1a1f",
    }
)
# A rehearsal runs on what production runs: the reviewed 17 image of
# restore-live-rehearsal.sh, until the upgrade (docs/operations/postgres-18-upgrade.md).
# Only a rehearsal may use it. 17 cannot read a dump of 18, so a forgotten change stops
# the rehearsal and never passes it.
REHEARSAL_POSTGRES_IMAGE = "postgres:17@sha256:67f41722b7a8cbdb868a44a4995c846eddfdc2973bccb291ce937dce88ad5675"

# The rows of every table, counted one by one. A partitioned table counts its partitions.
EXACT_COUNTS_SQL = """
SELECT n.nspname || '.' || c.relname,
  (xpath('/row/c/text()', query_to_xml(
    format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, ''
  )))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND n.nspname <> 'information_schema'
  AND n.nspname !~ '^pg_'
"""
# The ordinary drill only asks whether the tables are there and filled: an estimate does.
ESTIMATES_SQL = (
    "SELECT schemaname || '.' || relname, n_live_tup FROM pg_stat_user_tables"
)

# The API's variable for each separate-database domain (docker-compose.deploy.yml)
# and the restored database it reads.
API_DATABASE_VARIABLES = {
    "WXPRODUCTS_DATABASE_URL": "wxproducts",
    "WXWATCH_DATABASE_URL": "wxwatch",
    "EREGISTER_DATABASE_URL": "eregister",
    "JANITORIAL_DATABASE_URL": "janitorial",
    "TRANSPORT_DATABASE_URL": "transport",
}
# In prestart.sh order. The main database takes its name from --main-database.
HISTORIES = {
    "main": (None, "alembic.ini", "alembic_version"),
    **{
        name: (name, f"src/{name}/alembic.ini", f"{name}_alembic_version")
        for name in API_DATABASE_VARIABLES.values()
    },
}

REHEARSAL_PLAN_SCRIPT = """
import json, os
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError

plan = {}
for name, (ini, start) in json.loads(os.environ["DRILL_HISTORIES"]).items():
    scripts = ScriptDirectory.from_config(Config(ini))
    heads = scripts.get_heads()
    try:
        revision = scripts.get_revision(start)
        known = revision is not None and revision.revision == start
    except CommandError:
        known = False
    pending = []
    if known and len(heads) == 1:
        # Like Alembic upgrade, include branches that meet above the start.
        steps = scripts.iterate_revisions(heads[0], start, implicit_base=True)
        pending = [step.revision for step in steps]
        pending.reverse()
    plan[name] = dict(heads=heads, known=known, pending=pending)
print(json.dumps(plan))
"""

REHEARSAL_RUN_SCRIPT = """
import json, sys, time
from alembic import command
from alembic.config import Config
from alembic.runtime.environment import EnvironmentContext
from sqlalchemy.exc import DBAPIError

applied = []
configure = EnvironmentContext.configure

def timed_configure(self, *args, **kwargs):
    global last
    last = time.monotonic()

    def record(*, step, **kw):
        global last
        now = time.monotonic()
        applied.append([step.up_revision_id, now - last])
        last = now

    callbacks = kwargs.get("on_version_apply") or ()
    if callable(callbacks):
        callbacks = (callbacks,)
    kwargs["on_version_apply"] = (*callbacks, record)
    return configure(self, *args, **kwargs)

EnvironmentContext.configure = timed_configure
error = None
try:
    command.upgrade(Config(sys.argv[1]), "head")
    if applied:
        applied[-1][1] += time.monotonic() - last
except Exception as exc:
    cause = exc.orig if isinstance(exc, DBAPIError) else exc
    error = dict(kind=type(cause).__name__, sqlstate=getattr(cause, "sqlstate", None))
print(json.dumps(dict(applied=applied, error=error)))
"""

# Read-only GET endpoints from apps/api/fastapi/openapi.json: the current user (main
# database) and one list from each of the events, eregister and wxwatch databases.
# Each asks for one row. Events staff routes need an Events role that a superuser
# never implies, and the public listing refuses a staff token, so the events read is
# the public listing sent without a token (API_PUBLIC_READ_PATHS).
API_PUBLIC_READ_PATHS = ("/api/v1/events/listings?limit=1",)
API_READ_PATHS = (
    "/api/v1/auth/users/me",
    *API_PUBLIC_READ_PATHS,
    "/api/v1/eregister/observations?limit=1",
    "/api/v1/wxwatch/archive?limit=1",
)
# An account that can really sign in: the API refuses inactive, unapproved or
# not-yet-activated users, so a drill token for one would fail for the wrong reason.
SUPERUSER_SQL = (
    'SELECT id FROM public."user" WHERE is_superuser AND is_active '
    "AND NOT registration_pending "
    "AND NOT (password_setup_pending AND email_verified_at IS NULL) "
    "ORDER BY id LIMIT 1"
)
# Runs inside the API container. The token arrives by environment variable, never on
# a command line, and only paths and status codes are printed.
API_READ_SCRIPT = f"""
import json, os, urllib.error, urllib.request
headers = {{"Authorization": "Bearer " + os.environ["DRILL_TOKEN"]}}
public = set(json.loads(os.environ.get("DRILL_PUBLIC_PATHS", "[]")))
for path in json.loads(os.environ["DRILL_PATHS"]):
    request = urllib.request.Request(
        "http://127.0.0.1:{API_PORT}" + path, headers={{}} if path in public else headers
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            response.read()
            status = response.status
    except urllib.error.HTTPError as error:
        status = error.code
    except Exception:
        status = 0
    print(json.dumps({{"path": path, "status": status}}))
"""
API_TOKEN_SCRIPT = (
    "import os\n"
    "from datetime import timedelta\n"
    "from src.auth.utils import create_access_token\n"
    "print(create_access_token(os.environ['DRILL_USER_ID'], timedelta(minutes=15)))\n"
)
DAILY_REQUIRED = (
    "app_prod",
    "wxwatch",
    "wxproducts",
    "janitorial",
    "transport",
    "eregister",
)


def run(args, *, check=True, capture_output=False, text=False, **kwargs):
    """``subprocess.run``, but captured output cannot outgrow ``MAX_OUTPUT_BYTES``."""
    if not capture_output:
        return subprocess.run(args, check=check, **kwargs)
    pipe = subprocess.PIPE
    with subprocess.Popen(args, stdout=pipe, stderr=pipe, **kwargs) as process:
        output = {process.stdout: bytearray(), process.stderr: bytearray()}
        try:
            read_output(process, output)
            process.wait()
        except BaseException:  # the time limit too: never leave the command running
            process.kill()
            raise
    stdout, stderr = (o.decode() if text else bytes(o) for o in output.values())
    result = subprocess.CompletedProcess(args, process.returncode, stdout, stderr)
    if check:
        result.check_returncode()
    return result


def read_output(process, output):
    """Fill ``output`` ({pipe: bytearray}) until the command closes both pipes."""
    with selectors.DefaultSelector() as pipes:
        for pipe in output:
            pipes.register(pipe, selectors.EVENT_READ)
        while pipes.get_map():
            for ready, _ in pipes.select():
                chunk = os.read(ready.fd, 64 * 1024)
                output[ready.fileobj] += chunk
                if not chunk:
                    pipes.unregister(ready.fileobj)
            if sum(len(part) for part in output.values()) > MAX_OUTPUT_BYTES:
                raise RuntimeError(
                    f"{Path(process.args[0]).name} wrote more than "
                    f"{MAX_OUTPUT_BYTES // MIB} MiB of output"
                )


class StopNow(RuntimeError):
    """A time limit or a signal: nothing may come between this and the cleanup."""


def _raise_stop(reason):
    raise StopNow(reason)


def start_time_limit(seconds, task, stop=_raise_stop):
    """Stop the drill if ``task`` is not done in time; ``signal.alarm(0)`` ends it."""

    def expired(_signal, _frame):
        stop(f"{task} took longer than {seconds // 60} minutes")

    signal.signal(signal.SIGALRM, expired)
    signal.alarm(seconds)


def clean_up_when_stopped(stop=_raise_stop):
    """A cancelled drill still cleans up: raise, instead of ending on the spot."""

    def interrupted(number, _frame):
        stop(f"stopped by {signal.Signals(number).name}")

    for number in STOP_SIGNALS:
        # `nohup` ignores SIGHUP, so that the drill outlives a closed terminal.
        if number != signal.SIGHUP or signal.getsignal(number) != signal.SIG_IGN:
            signal.signal(number, interrupted)


def remove(removal, listing, name):
    """Remove a container or network. Returns [a problem] when it is still there."""
    deadline = time.monotonic() + CLEANUP_SECONDS
    while (left := deadline - time.monotonic()) > 0:
        try:
            # Its exit code is no answer: Docker may be removing the container by itself.
            subprocess.run(
                ["docker", *removal, name],
                check=False,
                timeout=left,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            found = subprocess.run(
                ["docker", *listing, "--quiet", "--filter", f"name={name}"],
                check=True,
                timeout=left,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            if not found.stdout.strip():
                return []
        except (OSError, subprocess.SubprocessError):  # fmt: skip
            pass
        time.sleep(1)
    problem = (
        f"{name} was not removed. Remove it by hand: docker {' '.join(removal)} {name}"
    )
    try:
        print(problem, file=sys.stderr)
    except (OSError, ValueError):  # fmt: skip
        pass  # The terminal is gone: the rest must still be removed.
    return [problem]


def warn_about_other_work_directories(work):
    """Count other same-user drill directories without opening them."""
    count = 0
    owner = os.geteuid()
    try:
        with os.scandir(work.parent) as siblings:
            for entry in siblings:
                if entry.name == work.name or not WORK_DIRECTORY_NAME.fullmatch(
                    entry.name
                ):
                    continue
                try:
                    metadata = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                if stat.S_ISDIR(metadata.st_mode) and metadata.st_uid == owner:
                    count += 1
        if count:
            print(
                f"Found {count} possible leftover restore drill work directories. "
                "Check whether another drill is active before cleanup.",
                file=sys.stderr,
            )
    except (OSError, ValueError):  # fmt: skip
        pass  # Directory inspection and warning output are best-effort.


def remove_container(name):
    # -v also removes an anonymous volume, so no restored data is left on the runner.
    return remove(["rm", "-f", "-v"], ["ps", "--all"], name)


DRILL_ERRORS = (
    OSError,
    ValueError,
    KeyError,
    AttributeError,
    TypeError,
    RuntimeError,
    subprocess.SubprocessError,
)


@contextmanager
def cleanup_step(problems, action):
    try:
        yield
    except DRILL_ERRORS as error:
        problems.append(f"{action}: {describe(error)}")


def clean_up(work, postgres, api):
    """Remove all that the drill made. Returns the problems."""
    problems = []
    with cleanup_step(problems, "could not disarm the drill time limit"):
        signal.alarm(0)
    # The decrypted dumps before anything that waits for Docker.
    with cleanup_step(problems, "could not remove the downloaded dumps"):
        shutil.rmtree(work, ignore_errors=True)
        try:
            work.stat()
        except FileNotFoundError:
            pass
        else:
            problems.append(f"the downloaded dumps are still in {work}")
    if api:
        with cleanup_step(problems, "could not remove the API container"):
            problems += api.stop()
    with cleanup_step(problems, "could not remove the database container"):
        problems += postgres.stop()
    if api:
        with cleanup_step(problems, "could not remove the drill network"):
            problems += api.remove_network()
    return problems


class NoCompleteSet(ValueError):
    """A backup source holds no usable set: none is complete, or it is past the age
    limit. Unlike tampering (a plain ValueError), another source may still hold one."""


def completed_at(marker):
    try:
        completed = datetime.datetime.fromisoformat(marker["completed_at"])
    except ValueError:
        # Python's own message would repeat the marker's text.
        raise ValueError("Backup timestamp is not a date") from None
    if completed.tzinfo is None:
        raise ValueError("Backup timestamp must include a timezone")
    return completed


def read_manifest(marker, environment, now, max_age_hours=DEFAULT_MAX_AGE_HOURS):
    """Validate the latest-success marker and return [(database, object key)].

    Its contents are checked before its age, so a damaged marker is never reported as
    merely too old (``NoCompleteSet``)."""
    entries = manifest_entries(marker, environment)
    age = now - completed_at(marker)
    if age.total_seconds() < 0:
        raise ValueError("Backup marker is dated in the future")
    if age > datetime.timedelta(hours=max_age_hours):
        # Before the encryption check: an old marker may predate encryption.
        raise NoCompleteSet(f"core backup older than {max_age_hours} hours")
    require_encrypted(entries)
    return entries


def require_encrypted(entries):
    """Raise unless every (database, key) is an encrypted dump."""
    plain = sorted({name for name, key in entries if not key.endswith(".age")})
    if plain:
        raise ValueError(f"Backup is not encrypted: {', '.join(plain)}")


def manifest_entries(marker, environment):
    """[(database, object key)] from a completion marker, refusing unsafe ones.

    Every key must be <environment>/core/<batch>/<database>.dump[.age], as
    backup-core.py writes it, in one batch that started shortly before the marker."""
    if marker.get("environment") != environment:
        raise ValueError("Backup manifest is for another environment")
    entries = marker.get("databases") or []
    names = [item["database"] for item in entries]
    if not names or len(set(names)) != len(names):
        raise ValueError("Backup manifest must list each database once")
    batches, result = set(), []
    for item in entries:
        name, key = item["database"], item["key"]
        if not DB_NAME.fullmatch(name):
            raise ValueError("Backup manifest has an invalid database name")
        folders, _, file = key.rpartition("/")
        root, _, batch = folders.rpartition("/")
        if (
            root != f"{environment}/core"
            or not CORE_BATCH.fullmatch(batch)
            or file not in (f"{name}.dump", f"{name}.dump.age")
        ):
            raise ValueError("Backup manifest has an unexpected object key")
        batches.add(batch)
        result.append((name, key))
    if len(batches) > 1:
        raise ValueError("Backup manifest mixes several backup sets")
    started = datetime.datetime.strptime(
        batches.pop().split("-")[0], "%Y%m%dT%H%M%SZ"
    ).replace(tzinfo=datetime.UTC)
    if not datetime.timedelta(0) <= completed_at(marker) - started <= MAX_CORE_BACKUP:
        raise ValueError("Backup manifest's time does not match its set")
    return result


def parse_daily_key(key):
    """(database, taken) for a scheduled backup dump key, or None for anything else."""
    parts = key.split("/")
    match = DAILY_DUMP.fullmatch(parts[-1])
    if parts[0] != "production" or len(parts) != 5 or not match:
        return None
    name, stamp = match.groups()
    if not DB_NAME.fullmatch(name) or ".." in parts:
        return None
    taken = datetime.datetime.strptime(stamp, "%Y%m%d_%H%M%S").replace(
        tzinfo=datetime.UTC
    )
    return name, taken


def discover_daily(
    keys, now, required=DAILY_REQUIRED, max_age_hours=DEFAULT_MAX_AGE_HOURS
):
    """Pick the newest dump per database from the scheduled backup's object keys.

    Every required database must have a dump no older than ``max_age_hours``; extra
    databases found (such as the CMS) are restored too.
    """
    newest = {}
    for key in keys:
        parsed = parse_daily_key(key)
        if parsed is None:
            continue
        name, taken = parsed
        if name not in newest or taken > newest[name][0]:
            newest[name] = (taken, key)
    missing = [name for name in required if name not in newest]
    if missing:
        raise NoCompleteSet(
            f"nightly dumps: no recent backup found for: {', '.join(missing)}"
        )
    cutoff = now - datetime.timedelta(hours=max_age_hours)
    stale = sorted(name for name in required if newest[name][0] < cutoff)
    if stale:
        raise NoCompleteSet(
            f"nightly dumps older than {max_age_hours} hours for: {', '.join(stale)}"
        )
    return [(name, newest[name][1]) for name in sorted(newest)]


def newest_core(marker, now, required, max_age_hours):
    """(taken, entries) of production's latest core backup.

    backup-core.py publishes this marker only once every database is saved, so one with
    a gap is refused as a bug or tampering, not skipped. An old one may lack a database
    that was made required after it was written: it is not used, so it only gives way."""
    if marker.get("absent_before_provisioning"):
        raise ValueError("Backup marker says a database was absent")
    entries = read_manifest(marker, "production", now, max_age_hours)
    if set(required) - {name for name, _ in entries}:
        raise ValueError("Backup marker does not cover every required database")
    return completed_at(marker), entries


def newest_daily(keys, now, required, max_age_hours):
    """(taken, entries) of the newest nightly dumps; taken is the earliest required one."""
    # Every listed dump, before looking for gaps, so that a gap cannot hide a bad one.
    dumps = [(parsed, key) for key in keys if (parsed := parse_daily_key(key))]
    if any(taken > now for (_, taken), _ in dumps):
        raise ValueError("A nightly dump is dated in the future")
    require_encrypted([(name, key) for (name, _), key in dumps])
    entries = discover_daily(keys, now, required, max_age_hours)
    taken = min(parse_daily_key(key)[1] for name, key in entries if name in required)
    return taken, entries


def latest_set(*finders):
    """The newest usable set across several backup sources (#3403).

    Each finder returns (taken, entries) or raises ``NoCompleteSet``. Returns
    (taken, entries, unused), where unused says why another source had no usable set.
    Any other error (a tampered marker) propagates, even when another source is fine."""
    found, unused = [], []
    for finder in finders:
        try:
            found.append(finder())
        except NoCompleteSet as error:
            unused.append(str(error))
    if not found:
        raise NoCompleteSet("; ".join(unused))
    taken, entries = max(found, key=lambda item: item[0])
    return taken, entries, unused


def earliest_set(*finders):
    """The oldest complete set across several backup sources (#2128).

    Each finder returns (taken, entries, skipped) or raises ``NoCompleteSet``. A source
    that has none is skipped; its error is raised only when no source has one. Any
    other error (a tampered marker) propagates. The skipped counts add up."""
    found, errors = [], []
    for finder in finders:
        try:
            found.append(finder())
        except NoCompleteSet as error:
            errors.append(error)
    if not found:
        raise errors[0]
    taken, entries, _ = min(found, key=lambda item: item[0])
    return taken, entries, sum(item[2] for item in found)


def discover_daily_oldest(keys, required=DAILY_REQUIRED):
    """The oldest complete set among the scheduled backup's kept dumps.

    A set is one day folder (production/YYYY/MM/DD/, one scheduled run a day). It is
    complete when it holds a dump of every required database; earlier incomplete days
    are skipped and counted. Within the day the earliest dump of each database is
    taken, and equal timestamps fall back to the key, so the choice is repeatable.
    Returns (taken, [(database, key)], skipped), where taken is the set's earliest dump.
    """
    days = {}
    for key in keys:
        parsed = parse_daily_key(key)
        day = "/".join(key.split("/")[1:4])
        if parsed is None or not DAILY_DAY.fullmatch(day):
            continue
        name, taken = parsed
        days.setdefault(day, {}).setdefault(name, []).append((taken, key))
    skipped = 0
    for day in sorted(days):
        dumps = days[day]
        if any(name not in dumps for name in required):
            skipped += 1
            continue
        chosen = {name: min(found) for name, found in dumps.items()}
        taken = min(item[0] for item in chosen.values())
        return taken, [(name, chosen[name][1]) for name in sorted(chosen)], skipped
    raise NoCompleteSet(
        f"No complete backup set found ({skipped} incomplete day(s) skipped)"
    )


def select_core_oldest(keys, environment, load):
    """The oldest complete backup-core.py set under <environment>/core/.

    ``keys`` lists that prefix and ``load(key)`` returns a parsed success.json. A batch
    with no success.json (an interrupted run), with databases absent before
    provisioning, or whose listed dumps are no longer all kept is skipped and counted.
    A marker naming another environment, an unsafe key or a key outside its own batch
    raises: that is tampering or a bug, not an incomplete set. Batch names start with
    their UTC time, so sorting them is chronological; equal times sort by the suffix.
    Returns (taken, [(database, key)], skipped).
    """
    prefix = f"{environment}/core/"
    present = set(keys)
    batches, markers = set(), set()
    for key in present:
        if not key.startswith(prefix):
            continue
        parts = key[len(prefix) :].split("/")
        if len(parts) != 2 or not CORE_BATCH.fullmatch(parts[0]):
            continue
        batches.add(parts[0])
        if parts[1] == "success.json":
            markers.add(parts[0])
    skipped = 0
    for batch in sorted(batches):
        if batch not in markers:
            skipped += 1
            continue
        marker = load(f"{prefix}{batch}/success.json")
        entries = manifest_entries(marker, environment)
        if any(not key.startswith(f"{prefix}{batch}/") for _, key in entries):
            raise ValueError("Backup manifest points outside its own batch")
        if marker.get("absent_before_provisioning") or any(
            key not in present for _, key in entries
        ):
            skipped += 1
            continue
        return completed_at(marker), entries, skipped
    raise NoCompleteSet(
        f"No complete backup set found for {environment} "
        f"({skipped} incomplete set(s) skipped)"
    )


def version_table_of(tables):
    """The single Alembic version table among a database's tables, or None."""
    found = sorted(t for t in tables if VERSION_TABLE.fullmatch(t))
    if len(found) > 1:
        raise ValueError("More than one Alembic version table")
    return found[0] if found else None


def check_database(
    name,
    version_table,
    revision,
    counts,
    heads,
    floors,
    non_alembic,
    require_head=True,
):
    """Return the problems with one restored database (empty list means it passed).

    ``counts`` maps each user table to its row count; ``version_table`` and
    ``revision`` are the database's Alembic version table and current revision.
    With ``require_head`` off (the oldest kept copy, taken under an earlier release)
    the revision only has to be recorded, not equal to the code head.
    """
    problems = []
    if not counts:
        return [f"{name}: restored with no tables"]
    if version_table is None:
        if not any(marker in name for marker in non_alembic):
            problems.append(f"{name}: no Alembic version table")
    elif version_table not in heads:
        problems.append(f"{name}: no code head recorded for {version_table}")
    elif not require_head:
        if not revision:
            problems.append(f"{name}: {version_table} records no revision")
    elif revision != heads[version_table]:
        problems.append(
            f"{name}: migration drift, backup is at {revision} but the code head is "
            f"{heads[version_table]}"
        )
    if sum(counts.values()) == 0:
        problems.append(f"{name}: every table restored empty")
    for table, floor in sorted(floors.get(name, {}).items()):
        if counts.get(table, 0) < floor:
            problems.append(
                f"{name}: {table} has {counts.get(table, 0)} rows, below the floor of {floor}"
            )
    return problems


def check_age_header(path):
    """Raise unless ``path`` starts like an age file addressed to an X25519 recipient.

    This is all a job without the private key can prove: the object is a real age
    file, not a plaintext dump. It cannot show who it is addressed to.
    """
    with Path(path).open("rb") as source:
        head = source.read(len(AGE_MAGIC) + len(AGE_X25519))
    if head != AGE_MAGIC + AGE_X25519:
        raise ValueError("Backup object is not an age file addressed to an X25519 key")


def decrypt_age(source, destination, identity):
    """Decrypt with the owner's private key file; never prints age's output."""
    try:
        run(
            ["age", "-d", "-i", str(identity), "-o", str(destination), str(source)],
            stdin=subprocess.DEVNULL,
            capture_output=True,
        )
    except FileNotFoundError:
        raise ValueError("age is not installed on this runner") from None
    except subprocess.CalledProcessError:
        raise ValueError("age could not decrypt the backup with this key") from None


def describe_backup(backup):
    """One summary line for the backup set that was restored."""
    sealed = backup.get("encrypted_only")
    line = _describe_pick(backup)
    if "download_bytes" in backup:
        line += (
            f"\n- Download: {backup['download_bytes'] / MIB:.1f} MiB of the "
            f"{backup['download_limit_mib']} MiB limit"
        )
    if sealed:
        line += (
            f"\n- Encrypted, not restored: {', '.join(sealed)}. Only the age header was "
            "checked (a real age file, not a plaintext dump); the private key is held "
            "offline, so the restore itself needs the owner's manual decrypt test "
            "(docs/operations/restore-drill.md)."
        )
    return line


SOURCES = {"core": "the core backup", "daily": "the nightly dumps"}


def _describe_pick(backup):
    source = SOURCES.get(backup.get("source"))
    if backup.get("pick") != "oldest":
        line = "- Backup picked: newest"
        if source:
            line += f", from {source}"
        if backup.get("taken_at"):
            line += f", taken {backup['taken_at']}"
        return line + "".join(
            f"\n- Not used: {why}" for why in backup.get("unused", [])
        )
    if not backup.get("taken_at"):
        return "- Backup picked: oldest complete set (none found)"
    return (
        f"- Backup picked: oldest complete set, from {source}, taken {backup['taken_at']} "
        f"({backup['age_days']} days old; {backup['skipped_incomplete']} "
        "incomplete set(s) skipped); migration revisions may be older than the code head"
    )


def render_summary(
    environment,
    results,
    timings,
    max_seconds,
    problems,
    api_checks=None,
    backup=None,
    rehearsal=None,
):
    """``api_checks`` is None when --api-check was off, else a list of
    ``{"name", "status": "pass"|"fail"|"skipped", "detail"}`` (paths and codes only).
    ``backup`` describes the set that was picked (see ``describe_backup``)."""
    total = sum(timings.values())
    verdict = "PASSED" if not problems and total <= max_seconds else "FAILED"
    # Nothing restored (encrypted backups, no key): never headline that as a pass.
    headline = (
        "ENCRYPTED, NOT RESTORED"
        if verdict == "PASSED"
        and backup
        and backup.get("encrypted_only")
        and not results
        else verdict
    )
    lines = [
        f"## Restore drill: {headline}",
        "",
        f"- Environment: {environment}",
        *([describe_backup(backup)] if backup else []),
        f"- Total time: {total:.0f}s of {max_seconds}s allowed",
        (
            "- Not yet verified: starting the API against the restored databases "
            "(ADR-0021 step 4), so recovery time is not yet proven end to end."
            if api_checks is None
            else "- API check: enabled (opt-in), results below."
        ),
        "",
        "| Phase | Seconds |",
        "| --- | --- |",
    ]
    lines += [f"| {phase} | {seconds:.0f} |" for phase, seconds in timings.items()]
    if api_checks is not None:
        lines += ["", "| API check | Result | Detail |", "| --- | --- | --- |"]
        lines += [
            f"| {item['name']} | {item['status']} | {item['detail']} |"
            for item in api_checks
        ]
    lines += [
        "",
        "| Database | Tables | Rows | Migration |",
        "| --- | --- | --- | --- |",
    ]
    for name, info in results.items():
        lines.append(
            f"| {name} | {info['tables']} | {info['rows']} | {info['revision'] or 'none'} |"
        )
    if rehearsal is not None:
        lines += rehearsal_lines(rehearsal)
    if total > max_seconds:
        problems = [*problems, f"total time {total:.0f}s exceeded {max_seconds}s"]
    if problems:
        lines += ["", "### Problems", *[f"- {item}" for item in problems]]
    return "\n".join(lines) + "\n", verdict == "PASSED"


def describe(error):
    """A log-safe description: tool output and arguments can quote data or secrets."""
    if isinstance(error, subprocess.CalledProcessError):
        return f"{Path(str(error.cmd[0])).name} exited with {error.returncode}"
    if isinstance(error, subprocess.TimeoutExpired):
        return "command timed out"
    return f"{type(error).__name__}: {error}"


class Source:
    """Where the dumps come from: an S3-compatible bucket, or a local directory."""

    def __init__(self, environment, source_dir=None):
        self.environment = environment
        self.source_dir = Path(source_dir) if source_dir else None
        if not self.source_dir:
            for key in ("DO_SPACES_BUCKET", "DO_SPACES_ENDPOINT", "AWS_ACCESS_KEY_ID"):
                if not os.environ.get(key):
                    raise ValueError(f"{key} is required")

    def exists(self, key):
        if self.source_dir:
            return (self.source_dir / key).is_file()
        # List instead of head-object: an access or network error must stop the drill,
        # not look like a missing marker.
        return key in self.list_keys(key)

    def head(self, key, field):
        """One field of an object's metadata, read without downloading the object."""
        return run(
            [
                "aws",
                "s3api",
                "head-object",
                "--bucket",
                os.environ["DO_SPACES_BUCKET"],
                "--key",
                key,
                "--query",
                field,
                "--output",
                "text",
                "--endpoint-url",
                os.environ["DO_SPACES_ENDPOINT"],
            ],
            capture_output=True,
            text=True,
        ).stdout.strip()

    def size(self, key):
        """An object's size in bytes."""
        if self.source_dir:
            return (self.source_dir / key).stat().st_size
        return int(self.head(key, "ContentLength"))

    def uploaded_at(self, key):
        """When the bucket received an object (a local file's modification time)."""
        if self.source_dir:
            return datetime.datetime.fromtimestamp(
                (self.source_dir / key).stat().st_mtime, datetime.UTC
            )
        text = self.head(key, "LastModified")
        try:
            return datetime.datetime.fromisoformat(text)
        except ValueError:
            # AWS CLI 1 prints the HTTP form.
            return email.utils.parsedate_to_datetime(text)

    def list_daily(self, now, days=3):
        """Object keys under production/YYYY/MM/DD/ for today and the days before."""
        keys = []
        for offset in range(days):
            day = (now - datetime.timedelta(days=offset)).strftime("%Y/%m/%d")
            prefix = f"production/{day}/"
            if self.source_dir:
                folder = self.source_dir / prefix
                keys += (
                    [f"{prefix}{p.name}" for p in folder.glob("*.dump*")]
                    if folder.is_dir()
                    else []
                )
                continue
            listing = run(
                [
                    "aws",
                    "s3api",
                    "list-objects-v2",
                    "--bucket",
                    os.environ["DO_SPACES_BUCKET"],
                    "--prefix",
                    prefix,
                    "--query",
                    "Contents[].Key",
                    "--output",
                    "json",
                    "--endpoint-url",
                    os.environ["DO_SPACES_ENDPOINT"],
                ],
                capture_output=True,
                text=True,
            ).stdout
            keys += json.loads(listing or "null") or []
        return keys

    def list_keys(self, prefix):
        """Every object key under ``prefix`` (the CLI follows every page)."""
        if self.source_dir:
            folder = self.source_dir / prefix
            if not folder.is_dir():
                return []
            return sorted(
                f"{prefix}{p.relative_to(folder).as_posix()}"
                for p in folder.rglob("*")
                if p.is_file()
            )
        listing = run(
            [
                "aws",
                "s3api",
                "list-objects-v2",
                "--bucket",
                os.environ["DO_SPACES_BUCKET"],
                "--prefix",
                prefix,
                "--query",
                "Contents[].Key",
                "--output",
                "json",
                "--endpoint-url",
                os.environ["DO_SPACES_ENDPOINT"],
            ],
            capture_output=True,
            text=True,
        ).stdout
        return json.loads(listing or "null") or []

    def list_folders(self, prefix):
        """The immediate sub-folders of ``prefix``, each ending in a slash."""
        if self.source_dir:
            folder = self.source_dir / prefix
            if not folder.is_dir():
                return []
            return sorted(f"{prefix}{p.name}/" for p in folder.iterdir() if p.is_dir())
        listing = run(
            [
                "aws",
                "s3api",
                "list-objects-v2",
                "--bucket",
                os.environ["DO_SPACES_BUCKET"],
                "--prefix",
                prefix,
                "--delimiter",
                "/",
                "--query",
                "CommonPrefixes[].Prefix",
                "--output",
                "json",
                "--endpoint-url",
                os.environ["DO_SPACES_ENDPOINT"],
            ],
            capture_output=True,
            text=True,
        ).stdout
        return json.loads(listing or "null") or []

    def list_all_daily(self):
        """Every kept scheduled dump key: production/YYYY/... only, never other
        production/ prefixes such as core/ or objects/."""
        keys = []
        for folder in self.list_folders("production/"):
            if YEAR_FOLDER.fullmatch(folder):
                keys += self.list_keys(folder)
        return keys

    def fetch(self, key, destination, size):
        """Download an object of ``size`` bytes, as read just before."""
        if self.source_dir:
            shutil.copyfile(self.source_dir / key, destination)
            return
        # The object may have changed since, so the download cannot write a file larger
        # than that (or 1 MiB, for the CLI's own small files).
        most = max(size, MIB)
        run(
            [
                "aws",
                "s3",
                "cp",
                f"s3://{os.environ['DO_SPACES_BUCKET']}/{key}",
                str(destination),
                "--endpoint-url",
                os.environ["DO_SPACES_ENDPOINT"],
                "--only-show-errors",
            ],
            preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (most, most)),
        )


def listed_name(kind, schema, name):
    """How the log names an object of a dump list. The names come from the backup, so
    only plain ones are repeated, and a function without its arguments."""
    if kind in ("FUNCTION", "PROCEDURE", "AGGREGATE"):
        name = name.partition("(")[0]
    # Schemas and a few others are in no schema: the list has "-" there.
    parts = [name] if schema == "-" else [schema, name]
    if not all(PLAIN_NAME.fullmatch(part) for part in parts):
        return f"{kind.lower()} (not a plain name)"
    return f"{kind.lower()} {'.'.join(parts)}"


class ThrowawayPostgres:
    def __init__(self, image, tmpfs_size, memory):
        self.name = f"restore-drill-{secrets.token_hex(4)}"
        self.image = image
        self.tmpfs_size = tmpfs_size
        self.memory = memory
        self.network = ["--network", "none"]  # every command goes through docker exec
        self.password = secrets.token_urlsafe(24)
        # Database -> its ordinary owner, for a rehearsal (see restore).
        self.owners = {}
        self.owner_password = secrets.token_urlsafe(24)
        self.created = False

    def data_mounts(self):
        """tmpfs mount for every path the image declares as a VOLUME.

        Docker puts an anonymous, disk-backed volume at each declared path unless
        something is already mounted at exactly that path. postgres:17 declares
        /var/lib/postgresql/data and postgres:18 declares /var/lib/postgresql (its data
        is in 18/docker below it), so one fixed path is wrong for one of them: restored
        production data would land on the runner's disk, or 18 would refuse to start.
        """
        inspected = run(
            [
                "docker",
                "image",
                "inspect",
                "--format",
                "{{json .Config.Volumes}}",
                self.image,
            ],
            capture_output=True,
            check=False,
            text=True,
        )
        if inspected.returncode != 0:
            run(["docker", "pull", "--quiet", self.image], stdout=subprocess.DEVNULL)
            inspected = run(
                [
                    "docker",
                    "image",
                    "inspect",
                    "--format",
                    "{{json .Config.Volumes}}",
                    self.image,
                ],
                capture_output=True,
                text=True,
            )
        declared = json.loads(inspected.stdout.strip() or "null") or {}
        if not declared:
            raise RuntimeError("The PostgreSQL image declares no data volume")
        mounts = []
        for path in sorted(declared):
            mounts += ["--tmpfs", f"{path}:rw,size={self.tmpfs_size}"]
        return mounts

    def assert_memory_only(self):
        """Fail the drill if any mount of the container is backed by disk."""
        inspected = run(
            ["docker", "inspect", "--format", "{{json .Mounts}}", self.name],
            capture_output=True,
            text=True,
        )
        mounts = json.loads(inspected.stdout.strip() or "[]") or []
        on_disk = [
            m.get("Destination", "?") for m in mounts if m.get("Type") != "tmpfs"
        ]
        if on_disk:
            raise RuntimeError(
                "The throwaway PostgreSQL has disk-backed storage at "
                + ", ".join(on_disk)
            )

    def start(self):
        mounts = self.data_mounts()
        self.created = True
        run(
            [
                "docker",
                "run",
                "-d",
                "--rm",
                "--name",
                self.name,
                "--label",
                DRILL_LABEL,
                # Passed by name so the value stays out of the command line and of
                # any CalledProcessError message.
                "-e",
                "POSTGRES_PASSWORD",
                *self.network,
                "--memory",
                self.memory,
                "--memory-swap",  # the same value: no swap on top
                self.memory,
                "--cpus",
                DATABASE_CPUS,
                "--pids-limit",
                DATABASE_PIDS,
                "--ulimit",
                "core=0:0",
                "--security-opt",
                "no-new-privileges",
                # Nothing on the host's disk but a small log.
                "--read-only",
                "--tmpfs",
                "/tmp:rw,size=16m",
                "--tmpfs",
                "/var/run/postgresql:rw,size=16m",
                "--log-opt",
                "max-size=10m",
                "--log-opt",
                "max-file=1",
                *mounts,
                # Its own time limit, for a drill that is killed before it can clean up.
                "--entrypoint",
                "timeout",
                self.image,
                "--kill-after=30",
                str(CONTAINER_SECONDS),
                "docker-entrypoint.sh",
                "postgres",
                "-c",
                # The write-ahead log shares the data limit; the default would let it take
                # 1 GB of it.
                "max_wal_size=128MB",
            ],
            stdout=subprocess.DEVNULL,
            env={**os.environ, "POSTGRES_PASSWORD": self.password},
        )
        self.assert_memory_only()
        for _ in range(90):
            # Over TCP: while the image sets itself up, a temporary server answers on the
            # socket only and is stopped again before the real one starts.
            ready = run(
                [
                    "docker",
                    "exec",
                    self.name,
                    "pg_isready",
                    "-h",
                    "127.0.0.1",
                    "-U",
                    "postgres",
                ],
                capture_output=True,
                check=False,
            )
            if ready.returncode == 0:
                return
            time.sleep(1)
        # The server log names the cause (bad data directory, out of memory);
        # it never contains the generated password.
        logs = run(
            ["docker", "logs", "--tail", "20", self.name],
            capture_output=True,
            text=True,
            check=False,
        )
        print(logs.stdout + logs.stderr, file=sys.stderr)
        raise RuntimeError("Throwaway PostgreSQL did not become ready")

    def psql(self, database, sql):
        return run(
            [
                "docker",
                "exec",
                self.name,
                "psql",
                "-X",
                "-At",
                "-F",
                "|",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "postgres",
                "-d",
                database,
                "-c",
                sql,
            ],
            capture_output=True,
            text=True,
        ).stdout.splitlines()

    def create_owner(self, database):
        """The kind of login that infra/postgres/init-databases.sh makes: it owns its
        database and has no other right."""
        owner = f"{database}_owner"
        run(
            [
                "docker",
                "exec",
                "-i",
                self.name,
                "psql",
                "-X",
                "-q",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "postgres",
                "-d",
                "postgres",
            ],
            # Not an argument: the password stays out of the command line.
            input=(
                f'CREATE ROLE "{owner}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE '
                f"NOREPLICATION NOBYPASSRLS PASSWORD '{self.owner_password}';\n"
            ).encode(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.owners[database] = owner
        return owner

    def check_owners(self, database, dump):
        """Refuse a dump in which anything with an owner, such as a schema, table, type or
        function, has another owner than the database. A restore gives everything to one
        login, so a migration would pass here and be refused on live. A deploy demands that
        the login that migrates a domain database owns it
        (infra/postgres/init-databases.sh)."""
        with Path(dump).open("rb") as source:
            listed = run(
                [
                    "docker",
                    "exec",
                    "-i",
                    self.name,
                    "pg_restore",
                    "--list",
                    "--create",  # the database itself, with its owner
                ],
                stdin=source,
                capture_output=True,
                check=False,
            )
        if listed.returncode:
            raise RuntimeError(
                f"pg_restore --list failed for {database} (exit {listed.returncode})"
            )
        # Not splitlines(): a name may hold what Python also takes for the end of a line.
        lines = listed.stdout.decode(errors="replace").split("\n")
        owners = [m[1] for line in lines if (m := LISTED_DATABASE.fullmatch(line))]
        if len(owners) != 1:
            raise ValueError(f"{database}: the dump does not name one database owner")
        unread = sum(
            not any(known.fullmatch(line) for known in LISTED_LINES) for line in lines
        )
        if unread:
            # The lines come from the backup, so the log gives only their number.
            raise ValueError(
                f"{database}: the owner cannot be read from {unread} lines of the "
                "dump's list"
            )
        others = [
            (m[1] or m[4], m[2] or m[5], m[3] or m[6])
            for line in lines
            if (m := LISTED_OBJECT.fullmatch(line))
            and m[7] not in (owners[0], DATABASE_OWNER_ROLE)
        ]
        if others:
            names = [listed_name(*other) for other in others]
            more = f" and {len(names) - 10} more" if len(names) > 10 else ""
            raise ValueError(
                f"{database}: not owned by the login that migrates it: "
                + ", ".join(names[:10])
                + more
            )

    def restore(self, database, dump, *, ordinary_owner=False):
        """Restore as the administrator, or as an ordinary owner made for this database:
        its tables then belong to that owner, and its migrations run with that login."""
        user = self.create_owner(database) if ordinary_owner else "postgres"
        run(
            [
                "docker",
                "exec",
                self.name,
                "createdb",
                "-U",
                "postgres",
                "-O",
                user,
                database,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with Path(dump).open("rb") as source:
            result = run(
                [
                    "docker",
                    "exec",
                    "-i",
                    self.name,
                    "pg_restore",
                    "-U",
                    user,
                    "--no-owner",
                    "--no-privileges",
                    "--exit-on-error",
                    "-d",
                    database,
                ],
                stdin=source,
                capture_output=True,
                check=False,
            )
        if result.returncode:
            # pg_restore errors can quote data; report only that it failed, and whether
            # the restored data outgrew its limit.
            full = b"No space left on device" in result.stderr
            raise RuntimeError(
                f"pg_restore failed for {database} (exit {result.returncode})"
                + (": the data is over --tmpfs-size" if full else "")
            )

    def inspect(self, database, *, rehearsal=False):
        """Row counts, version table and revision. For a rehearsal the counts are exact
        and there is exactly one revision."""
        self.psql(database, "ANALYZE")
        version_tables = self.psql(
            database,
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_name LIKE '%alembic_version'",
        )
        counts = {}
        for line in self.psql(
            database, EXACT_COUNTS_SQL if rehearsal else ESTIMATES_SQL
        ):
            table, _, rows = line.rpartition("|")
            # Both go into the log or the result file, and the names come from the
            # backup.
            if not (TABLE.fullmatch(table) and rows.isascii() and rows.isdigit()):
                raise ValueError(
                    f"{database} has a table without a plain name or row count"
                )
            counts[table] = int(rows)
        version_table = version_table_of(version_tables)
        revision = None
        if version_table:
            sql = f"SELECT version_num FROM public.{version_table}"
            revisions = self.psql(database, sql)
            if rehearsal and len(revisions) != 1:
                raise ValueError(f"{database}: expected one migration revision")
            revision = (revisions or [None])[0]
        if revision and not REVISION.fullmatch(revision):
            raise ValueError(
                f"{database} has a migration revision that is not a plain name"
            )
        return counts, version_table, revision

    def stop(self):
        return remove_container(self.name) if self.created else []


class ApiUnderTest:
    """The release's API image on an internal Docker network with the throwaway
    PostgreSQL. The network has no route out, so nothing here can reach a production
    service or the internet; no volume is mounted; Redis stays unset, so the API
    uses in-memory rate limiting and no lockout store. Every secret is random and
    exists only for this run."""

    prefix = "restore-drill-api-"
    memory = API_MEMORY
    cpus = API_CPUS

    def __init__(self, image, postgres, databases, main_database):
        suffix = secrets.token_hex(4)
        self.name = f"{self.prefix}{suffix}"
        self.network = f"restore-drill-net-{suffix}"
        self.image = image
        self.postgres = postgres
        self.databases = set(databases)
        self.main_database = main_database
        self.secret_key = "drill-" + secrets.token_urlsafe(48)
        self.superuser_password = "drill-" + secrets.token_urlsafe(24)
        self.created = False
        self.network_created = False

    def _environment(self):
        """(plain settings, secret settings); secrets are passed by name only."""
        plain = {
            "PROJECT_NAME": "Restore drill",
            "ENVIRONMENT": "production",
            "POSTGRES_SERVER": "drill-db",
            "POSTGRES_PORT": "5432",
            "POSTGRES_USER": "postgres",
            "POSTGRES_DB": self.main_database,
            "FIRST_SUPERUSER": "restore-drill@example.com",
            "TELEMETRY_ENABLED": "false",
            # The drill's token has no second factor. This throwaway container sits
            # on an internal-only network, so it reads with MFA enforcement off; the
            # live API keeps its own setting.
            "AUTH_PRIVILEGED_MFA_MODE": "disabled",
        }
        secret = {
            "SECRET_KEY": self.secret_key,
            "FIRST_SUPERUSER_PASSWORD": self.superuser_password,
            "POSTGRES_PASSWORD": self.postgres.password,
            # Production settings refuse to start without a TOTP encryption key
            # (privileged MFA is enforced). A throwaway Fernet key satisfies that;
            # the drill never reads stored TOTP secrets.
            "AUTH_TOTP_ENCRYPTION_KEYS": json.dumps(
                [base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()]
            ),
            # The API refuses to start outside local without these
            # (apps/api/fastapi/src/startup_secrets.py); throwaway, distinct values.
            "EMAIL_HASH_PEPPER": secrets.token_urlsafe(48),
            "GAA_ADMIN_SSO_CLIENT_SECRET": "drill-gaa-" + secrets.token_urlsafe(48),
            "CMS_SSO_CLIENT_SECRET": "drill-cms-" + secrets.token_urlsafe(48),
            # TRUSTED_WEB_SECRET stays unset: optional, and no web host calls the drill API.
        }
        for variable, database in API_DATABASE_VARIABLES.items():
            if database in self.databases:
                owner = self.postgres.owners.get(database)
                login = (
                    f"{owner}:{self.postgres.owner_password}"
                    if owner
                    else f"postgres:{self.postgres.password}"
                )
                secret[variable] = f"postgresql://{login}@drill-db:5432/{database}"
        return plain, secret

    def create_network(self):
        """Call before the database starts: a container without a network cannot join one."""
        self.network_created = True
        run(
            [
                "docker",
                "network",
                "create",
                "--label",
                DRILL_LABEL,
                "--internal",
                # No address of the host on it either (Docker 28 and later).
                "--opt",
                "com.docker.network.bridge.gateway_mode_ipv4=isolated",
                self.network,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.postgres.network = [
            "--network",
            self.network,
            "--network-alias",
            "drill-db",
        ]

    def image_command(self):
        """What the image itself would run."""
        inspected = run(
            [
                "docker",
                "image",
                "inspect",
                "--format",
                "[{{json .Config.Entrypoint}}, {{json .Config.Cmd}}]",
                self.image,
            ],
            capture_output=True,
            text=True,
        )
        entrypoint, command = json.loads(inspected.stdout)
        if not (entrypoint or command):
            raise RuntimeError("The API image names no command")
        return [*(entrypoint or []), *(command or [])]

    def start(self):
        plain, secret = self._environment()
        image_command = self.image_command()
        command = [
            "docker",
            "run",
            "-d",
            "--pull",
            "never",
            "--name",
            self.name,
            "--label",
            DRILL_LABEL,
            "--network",
            self.network,
            "--memory",
            self.memory,
            "--memory-swap",  # the same value: no swap on top
            self.memory,
            "--cpus",
            self.cpus,
            "--pids-limit",
            API_PIDS,
            "--ulimit",
            "core=0:0",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            # Nothing on the host's disk but a small log.
            "--read-only",
            "--tmpfs",
            "/tmp:rw,size=64m",
            "--log-opt",
            "max-size=10m",
            "--log-opt",
            "max-file=1",
            # Its own time limit, as for the database.
            "--entrypoint",
            "timeout",
        ]
        for key, value in plain.items():
            command += ["-e", f"{key}={value}"]
        for key in secret:
            command += ["-e", key]
        self.created = True
        run(
            [
                *command,
                self.image,
                "--kill-after=30",
                str(CONTAINER_SECONDS),
                *image_command,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env={**os.environ, **secret},
        )

    def running(self):
        result = run(
            ["docker", "inspect", "-f", "{{.State.Running}}", self.name],
            capture_output=True,
            text=True,
            check=False,
        )
        return result.returncode == 0 and result.stdout.strip() == "true"

    def why_it_stopped(self):
        """The exit code, and what the log says that cannot be restored data."""
        state = run(
            [
                "docker",
                "inspect",
                "-f",
                "{{.State.ExitCode}} {{.State.OOMKilled}}",
                self.name,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        code, _, out_of_memory = state.stdout.strip().partition(" ")
        why = [f"exit {code}" if code.isdigit() else "exit code unknown"]
        # 137: killed. Docker does not always say that it was for the memory.
        if out_of_memory == "true" or code == "137":
            why.append(f"probably over its {self.memory} memory limit")
        logs = run(
            ["docker", "logs", "--tail", "200", self.name],
            capture_output=True,
            check=False,
        )
        return log_details(why, logs)

    def explain(self, error):
        """``describe``, and why the container stopped or its command was killed."""
        said = describe(error)
        if isinstance(error, StopNow):
            return said
        try:
            if not self.running():
                return f"{said} (container stopped: {self.why_it_stopped()})"
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):  # fmt: skip
            return said
        # The database has a limit of its own, so only for a command in this container.
        if getattr(error, "returncode", None) == 137 and self.name in error.cmd:
            return f"{said} (probably over its {self.memory} memory limit)"
        return said

    def wait_healthy(self, timeout):
        deadline = time.monotonic() + timeout
        while True:
            if not self.running():
                raise RuntimeError(
                    "API container exited before it became healthy "
                    f"({self.why_it_stopped()})"
                )
            result = run(
                [
                    "docker",
                    "exec",
                    self.name,
                    "curl",
                    "--silent",
                    "--max-time",
                    "5",
                    f"http://127.0.0.1:{API_PORT}/api/v1/utils/health-check/",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode == 0 and result.stdout.strip() == "true":
                return
            if time.monotonic() >= deadline:
                raise RuntimeError(f"API health check not true within {timeout}s")
            time.sleep(2)

    def mint_token(self, user_id):
        """A 15-minute access token from the app's own function and the drill key."""
        result = run(
            [
                "docker",
                "exec",
                "-e",
                "DRILL_USER_ID",
                self.name,
                API_PYTHON,
                "-c",
                API_TOKEN_SCRIPT,
            ],
            capture_output=True,
            text=True,
            env={**os.environ, "DRILL_USER_ID": user_id},
        )
        token = result.stdout.strip()
        if not token:
            raise RuntimeError("API container returned no access token")
        return token

    def read(self, token, paths):
        """{path: status code} for each path, requested from inside the container."""
        result = run(
            [
                "docker",
                "exec",
                "-e",
                "DRILL_TOKEN",
                "-e",
                "DRILL_PATHS",
                "-e",
                "DRILL_PUBLIC_PATHS",
                self.name,
                API_PYTHON,
                "-c",
                API_READ_SCRIPT,
            ],
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "DRILL_TOKEN": token,
                "DRILL_PATHS": json.dumps(paths),
                "DRILL_PUBLIC_PATHS": json.dumps(list(API_PUBLIC_READ_PATHS)),
            },
        )
        statuses = {}
        for line in result.stdout.splitlines():
            try:
                item = json.loads(line)
                statuses[str(item["path"])] = int(item["status"])
            except (ValueError, KeyError, TypeError):  # fmt: skip
                continue
        return statuses

    def stop(self):
        return remove_container(self.name) if self.created else []

    def remove_network(self):
        """Call after the PostgreSQL container is gone, so nothing is attached."""
        if not self.network_created:
            return []
        return remove(["network", "rm"], ["network", "ls"], self.network)


def log_details(why, logs):
    """``why``, and what the output says that cannot be restored data."""
    text = (logs.stdout + b"\n" + logs.stderr).decode(errors="replace")
    public = set(SETTING.findall(DEPLOY_FILE.read_text()))
    # The log is JSON, so a line break inside a message is written as "\\n".
    words = dict.fromkeys(re.findall(r"\w+", text.replace("\\n", " ")))
    kinds = [word for word in words if word in ERROR_KINDS]
    settings = [word for word in words if word in public]
    for label, found in (("errors", kinds), ("settings named", settings)):
        if found:
            why.append(f"{label}: {', '.join(found[-10:])}")
    return "; ".join(why)


class Rehearsal(ApiUnderTest):
    """The next release's image beside the restored copy. It only waits; every step is a
    command in it, so each has its own exit code and its own output."""

    prefix = "restore-drill-rehearsal-"
    memory = REHEARSAL_MEMORY
    cpus = "1"

    def _environment(self):
        """The settings of the prestart service in docker-compose.deploy.yml, no others: a
        migration that needs one more must fail here first."""
        plain, secret = super()._environment()
        del plain["TELEMETRY_ENABLED"]
        for name in ("GAA_ADMIN_SSO_CLIENT_SECRET", "CMS_SSO_CLIENT_SECRET"):
            del secret[name]
        plain |= {
            "EREGISTER_DB_NAME": "eregister",
            "WXPRODUCTS_DB_NAME": "wxproducts",
            "ORG_SECRET_ENCRYPTION_KEYS": "[]",
            "MIGRATION_LOCK_TIMEOUT": "10s",
            "DB_IDLE_IN_TRANSACTION_TIMEOUT": "300",
        }
        return plain, secret

    def image_command(self):
        return ["sleep", "infinity"]

    def script(self, step, script, *args, **settings):
        """The JSON object on the script's last line; ``step`` names it in an error."""
        command = ["docker", "exec"]
        for key in settings:
            command += ["-e", key]
        try:
            result = run(
                [*command, self.name, API_PYTHON, "-c", script, *args],
                capture_output=True,
                env={**os.environ, **settings},
            )
        except subprocess.CalledProcessError as error:
            raise RuntimeError(f"{step}: {self.explain(error)}") from None
        # Earlier lines and even decoding errors can quote data.
        try:
            return json.loads(result.stdout.rstrip().rpartition(b"\n")[2])
        except (ValueError, RecursionError):  # fmt: skip
            raise ValueError(f"{step}: no readable result") from None

    def prestart(self):
        result = run(
            ["docker", "exec", self.name, "bash", "scripts/prestart.sh"],
            capture_output=True,
            check=False,
        )
        if result.returncode:
            why = log_details([f"exit {result.returncode}"], result)
            return [f"prestart failed ({why})"]
        return []


def revision_list(items):
    return (
        isinstance(items, list)
        and all(isinstance(item, str) and REVISION.fullmatch(item) for item in items)
        and len(set(items)) == len(items)
    )


def check_plan(plan, histories):
    """Check every history before changing the first one."""
    if not isinstance(plan, dict) or plan.keys() != HISTORIES.keys():
        raise ValueError("Invalid rehearsal plan")
    problems = []
    for name, history in histories.items():
        item = plan[name]
        start = history["start"]
        if not (
            isinstance(item, dict)
            and item.keys() == {"heads", "known", "pending"}
            and isinstance(item["known"], bool)
            and revision_list(item["heads"])
            and revision_list(item["pending"])
        ):
            raise ValueError(f"{name}: invalid rehearsal plan")
        heads, pending = item["heads"], item["pending"]
        if len(heads) != 1:
            problems.append(
                f"{name}: expected one image head, found {', '.join(heads) or 'none'}"
            )
        else:
            history["head"] = heads[0]
        if not item["known"]:
            problems.append(f"{name}: image does not know {start}")
        elif len(heads) == 1:
            if start in pending or (pending or [start])[-1] != heads[0]:
                raise ValueError(f"{name}: invalid pending revisions")
            history["pending"] = pending
    return problems


def check_run(result, pending):
    """The revisions with their seconds, and the error. After an error they were only
    attempted, and only a prefix of the plan can have run."""
    invalid = ValueError("Invalid migration result")
    if not isinstance(result, dict) or result.keys() != {"applied", "error"}:
        raise invalid
    applied, error = result["applied"], result["error"]
    if not isinstance(applied, list) or len(applied) > len(pending):
        raise invalid
    for index, pair in enumerate(applied):
        if not (
            isinstance(pair, list)
            and len(pair) == 2
            and pair[0] == pending[index]
            and type(pair[1]) in (int, float)
            and 0 <= pair[1] <= CONTAINER_SECONDS
        ):
            raise invalid
    if error is None:
        if len(applied) != len(pending):
            raise invalid
        return applied, None
    if not isinstance(error, dict) or error.keys() != {"kind", "sqlstate"}:
        raise invalid
    kind, state = error["kind"], error["sqlstate"]
    if not isinstance(kind, str) or not re.fullmatch(
        r"[A-Za-z_][A-Za-z0-9_]{0,127}", kind
    ):
        raise invalid
    if state is not None:
        if not isinstance(state, str) or not re.fullmatch(r"[0-9A-Z]{5}", state):
            raise invalid
        kind += f" ({state})"
    # A callback does not prove a commit. The transaction may have rolled back.
    if len(applied) == len(pending):
        return applied, f"finishing after {pending[-1]} failed: {kind}"
    # The first one may not have begun: the connection and the settings come before it.
    where = "" if applied else "before or in "
    return applied, f"{where}{pending[len(applied)]} failed: {kind}"


def compare_tables(report, name, before, after):
    report["tables"][name] = {
        table: [count, after.get(table, "gone")]
        for table, count in sorted(before.items())
        if table not in after or after[table] < count
    }
    report["new_tables"][name] = len(after.keys() - before.keys())


def rehearse(api, results, versions, report, limit):
    """Run the image's new migrations on the restored copy, fill ``report``, and return
    the problems. A migration that fails ends it; a slow one does not."""
    histories = report["histories"]
    databases = {}
    configs = {}
    problems = []
    for name, (database, ini, table) in HISTORIES.items():
        database = database or api.main_database
        databases[name] = database
        if database not in results:
            problems.append(f"{name}: not restored")
            continue
        start = results[database]["revision"]
        if versions[database] != table or not start:
            problems.append(f"{name}: expected a revision in {table}")
            continue
        configs[name] = [ini, start]
        histories[name] = {
            "start": start,
            "head": None,
            "pending": [],
            "applied": [],
            "result": "not run",
        }
    if problems:
        return problems

    api.databases = set(results)
    api.start()
    plan = api.script(
        "rehearsal plan", REHEARSAL_PLAN_SCRIPT, DRILL_HISTORIES=json.dumps(configs)
    )
    problems = check_plan(plan, histories)
    if problems:
        return problems
    for name, history in histories.items():
        if not history["pending"]:
            history["result"] = "nothing new"
            continue
        history["result"] = "stopped"  # until its result is known
        result = api.script(name, REHEARSAL_RUN_SCRIPT, configs[name][0])
        applied, error = check_run(result, history["pending"])
        if error:
            history["attempted"] = applied
            history["result"] = error
            problems.append(f"{name}: {error}")
            return problems
        history["applied"] = applied
        history["result"] = "passed"
        for revision, seconds in applied:
            if seconds > limit:
                history["result"] = "too slow"
                problems.append(
                    f"{name}: {revision} took {seconds:.2f}s, over {limit}s"
                )

    problems += api.prestart()
    for name, database in databases.items():
        counts, table, revision = api.postgres.inspect(database, rehearsal=True)
        history = histories[name]
        if table != HISTORIES[name][2] or revision != history["head"]:
            history["result"] = "wrong revision"
            problems.append(
                f"{name}: expected {history['head']}, found {revision or 'none'}"
            )
        compare_tables(report, name, results[database]["counts"], counts)
    return problems


def rehearsal_lines(report):
    lines = [
        "",
        "### Migration rehearsal",
        "",
        f"Image: `{report['image']}`",
        "",
        f"PostgreSQL: `{report['postgres_image']}`",
        "",
        (
            "For the domain databases the rehearsal checks who owns the objects, except "
            "extensions. Production's privileges are not restored, so a migration that "
            "lacks one on live can pass here."
        ),
        "",
        "| History | From | To | New revisions | Seconds | Result |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    histories = report["histories"]
    slow = []
    for name, history in histories.items():
        total = sum(seconds for _, seconds in history["applied"])
        lines.append(
            f"| {name} | {history['start']} | {history['head'] or '-'} | "
            f"{len(history['pending'])} | {total:.2f} | {history['result']} |"
        )
        slow.extend(
            f"| {name} | {revision} | {seconds:.2f} |"
            for revision, seconds in history["applied"]
            if seconds > 1
        )
    if report.get("skipped"):
        lines += ["", report["skipped"]]
    elif histories and all(h["result"] == "nothing new" for h in histories.values()):
        lines += ["", "This image has no new migrations: nothing was rehearsed"]
    if slow:
        lines += [
            "",
            "Revisions over one second",
            "",
            "| History | Revision | Seconds |",
            "| --- | --- | --- |",
            *slow,
        ]
    attempted = [
        f"- {name}: {revision}, {seconds:.2f} s"
        for name, history in histories.items()
        for revision, seconds in history.get("attempted", ())
    ]
    if attempted:
        lines += [
            "",
            "Attempted before the failure, maybe rolled back:",
            "",
            *attempted,
        ]
    changes = [
        f"| {name} | {table} | {before} | {after} |"
        for name, tables in report["tables"].items()
        for table, (before, after) in tables.items()
    ]
    if changes:
        lines += [
            "",
            "| History | Table | Before | After |",
            "| --- | --- | --- | --- |",
            *changes,
        ]
    if report["new_tables"]:
        counts = report["new_tables"].items()
        lines += ["", "New tables: " + ", ".join(f"{n} {c}" for n, c in counts)]
    return lines


def run_api_check(api, postgres, main_database, timings, timeout):
    """Return (checks, problems). Never raises; details are paths and codes only."""
    checks, problems = [], []

    def passed(name, detail):
        checks.append({"name": name, "status": "pass", "detail": detail})

    def failed(name, detail):
        checks.append({"name": name, "status": "fail", "detail": detail})
        problems.append(f"API check {name}: {detail}")

    caught = (OSError, ValueError, RuntimeError, subprocess.SubprocessError)

    started = time.monotonic()
    try:
        api.start()
        passed("start", "container started")
    except caught as error:
        failed("start", describe(error))
    timings["api_start"] = time.monotonic() - started
    if problems:
        return checks, problems

    started = time.monotonic()
    try:
        api.wait_healthy(timeout)
        passed("health", "/api/v1/utils/health-check/ returned true")
    except caught as error:
        failed("health", describe(error))
    timings["health"] = time.monotonic() - started
    if problems:
        return checks, problems

    started = time.monotonic()
    try:
        ids = postgres.psql(main_database, SUPERUSER_SQL)
        if not ids or not ids[0].strip():
            failed(
                "authenticate",
                "no active superuser in the restored main database, so "
                "authenticated recovery cannot be proven",
            )
        else:
            token = api.mint_token(str(uuid.UUID(ids[0].strip())))
            passed("authenticate", "15-minute token for a restored superuser")
            statuses = api.read(token, list(API_READ_PATHS))
            if not api.running():
                raise RuntimeError("no more answers")
            for path in API_READ_PATHS:
                code = statuses.get(path)
                if code == 200:
                    passed(f"GET {path}", "200")
                else:
                    failed(f"GET {path}", f"expected 200, got {code or 'no response'}")
    except caught as error:
        failed("authenticated reads", api.explain(error))
    timings["authenticated_reads"] = time.monotonic() - started
    return checks, problems


def drill(args):
    environment = args.environment
    heads = json.loads(Path(args.heads).read_text())
    floors = (
        json.loads(Path(args.floors).read_text())
        if args.floors and Path(args.floors).exists()
        else {}
    )
    non_alembic = [item for item in args.non_alembic.split(",") if item]
    source = Source(environment, args.source_dir)
    work = Path(tempfile.mkdtemp(prefix=WORK_DIRECTORY_PREFIX))
    work.chmod(0o700)
    postgres = ThrowawayPostgres(args.image, args.tmpfs_size, args.memory)
    api = None
    rehearsal = None
    versions = {}
    if args.api_check:
        api = ApiUnderTest(args.api_image, postgres, [], args.main_database)
    elif args.rehearse_image:
        api = Rehearsal(args.rehearse_image, postgres, [], args.main_database)
        rehearsal = {
            "image": args.rehearse_image,
            "postgres_image": args.image,
            "histories": {},
            "tables": {},
            "new_tables": {},
            "skipped": "Rehearsal not run: restore or migration checks failed first",
        }
    api_checks = None
    timings, results, problems = {}, {}, []
    backup = {"pick": args.pick}
    required = tuple(item for item in args.required.split(",") if item)
    phase = "work"
    stop_error = None
    failure = None

    def stop(reason):
        nonlocal stop_error
        if phase == "report":
            return
        error = StopNow(reason)
        if stop_error is None:
            stop_error = error
        if phase == "work":
            raise error

    try:
        clean_up_when_stopped(stop)
        started = time.monotonic()
        start_time_limit(DOWNLOAD_SECONDS, "Choosing and downloading the backup", stop)
        now = datetime.datetime.now(datetime.UTC)
        marker_key = f"{environment}/core/latest-success.json"
        oldest = None
        warn_about_other_work_directories(work)
        has_marker = source.exists(marker_key)

        def load(key):
            size = source.size(key)
            if size > MAX_MARKER_BYTES:
                raise ValueError("Backup marker is larger than any real one")
            path = work / "marker.json"
            source.fetch(key, path, size)
            return json.loads(path.read_text())

        if args.pick == "oldest":
            # Daily dumps from before the core marker existed are still kept, and are
            # older than any core set: look at both, take the earliest (#2128).
            finders = []
            if has_marker:
                finders.append(
                    lambda: select_core_oldest(
                        source.list_keys(f"{environment}/core/"), environment, load
                    )
                )
            if environment == "production":
                finders.append(
                    lambda: discover_daily_oldest(source.list_all_daily(), required)
                )
            if not finders:
                raise ValueError(f"No backup marker found for {environment}")
            oldest = earliest_set(*finders)
        elif environment == "production":
            # Only a hand-run core backup writes the marker, so it can be weeks old
            # while the nightly dumps are fine: look at both, take the latest (#3403).
            def core_set():
                if not has_marker:
                    raise NoCompleteSet("core backup, no marker found")
                return newest_core(load(marker_key), now, required, args.max_age_hours)

            taken, entries, unused = latest_set(
                lambda: newest_daily(
                    source.list_daily(now), now, required, args.max_age_hours
                ),
                core_set,
            )
            backup["taken_at"] = taken.isoformat()
            if unused:
                backup["unused"] = unused
        elif has_marker:
            marker = load(marker_key)
            entries = read_manifest(marker, environment, now, args.max_age_hours)
            backup["taken_at"] = completed_at(marker).isoformat()
        else:
            raise ValueError(f"No backup marker found for {environment}")
        if oldest:
            taken, entries, skipped = oldest
            backup |= {
                "taken_at": taken.isoformat(),
                "age_days": max(0, (now - taken).days),
                "skipped_incomplete": skipped,
            }
        core = any(key.startswith(f"{environment}/core/") for _, key in entries)
        backup["source"] = "core" if core else "daily"
        if len(entries) > MAX_DATABASES:
            raise ValueError(f"The backup set lists {len(entries)} databases")
        # Only the oldest pick can hold a plaintext dump, and only one that the bucket
        # got before backups were encrypted (#2356).
        plain = [key for _, key in entries if not key.endswith(".age")]

        def refuse_later_plaintext():
            if any(source.uploaded_at(key) >= ENCRYPTED_SINCE for key in plain):
                require_encrypted(entries)

        refuse_later_plaintext()
        # The whole set is measured before the first dump is downloaded.
        sizes = {key: source.size(key) for _, key in entries}
        size = sum(sizes.values())
        backup["download_bytes"] = size
        backup["download_limit_mib"] = args.max_download_mib
        if size > args.max_download_mib * MIB:
            raise ValueError(
                f"The backup set is {size / MIB:.1f} MiB, over the "
                f"{args.max_download_mib} MiB download limit. If the databases really "
                "grew this much, raise the limit: docs/operations/restore-drill.md"
            )
        dumps, sealed = {}, []
        for name, key in entries:
            if not key.endswith(".age"):
                dumps[name] = work / f"{name}.dump"
                source.fetch(key, dumps[name], sizes[key])
                continue
            encrypted = work / f"{name}.dump.age"
            source.fetch(key, encrypted, sizes[key])
            check_age_header(encrypted)
            if args.age_identity:
                dumps[name] = work / f"{name}.dump"
                decrypt_age(encrypted, dumps[name], args.age_identity)
            else:
                sealed.append(name)
            encrypted.unlink()
        if sealed:
            backup["encrypted_only"] = sorted(sealed)
            if rehearsal:
                problems.append(
                    "the rehearsal needs --age-identity: encrypted backups cannot be restored without the private key"
                )
            elif api:
                problems.append(
                    "the API check needs --age-identity: encrypted backups cannot be restored without the private key"
                )
        # Again, for an object that changed after the first look.
        refuse_later_plaintext()
        signal.alarm(0)
        timings["download"] = time.monotonic() - started

        started = time.monotonic()
        start_time_limit(RESTORE_SECONDS, "Restoring and checking the databases", stop)
        if dumps:
            if api:
                api.create_network()
            postgres.start()
        timings["start database"] = time.monotonic() - started

        started = time.monotonic()
        # Like production's prestart service (docker-compose.deploy.yml): each domain
        # database by its ordinary owner, the main one by the server's administrator, who
        # may change a table of any owner.
        ordinary = set(API_DATABASE_VARIABLES.values()) if rehearsal else set()
        for name, dump in dumps.items():
            if name in ordinary:
                postgres.check_owners(name, dump)
        for name, dump in dumps.items():
            postgres.restore(name, dump, ordinary_owner=name in ordinary)
            dump.unlink()
        timings["restore"] = time.monotonic() - started

        started = time.monotonic()
        for name in dumps:
            counts, version_table, revision = postgres.inspect(
                name, rehearsal=rehearsal is not None
            )
            versions[name] = version_table
            results[name] = {
                "tables": len(counts),
                "rows": sum(counts.values()),
                "revision": revision,
                "counts": counts,
            }
            problems += check_database(
                name,
                version_table,
                revision,
                counts,
                heads,
                floors,
                non_alembic,
                require_head=args.pick == "newest",
            )
        timings["verify"] = time.monotonic() - started

        if rehearsal:
            if not problems and sum(timings.values()) <= args.max_seconds:
                rehearsal.pop("skipped")
                started = time.monotonic()
                try:
                    problems += rehearse(
                        api, results, versions, rehearsal, args.max_revision_seconds
                    )
                finally:
                    timings["rehearsal"] = time.monotonic() - started
        elif api:
            api.databases = set(dumps)
            if problems:
                api_checks = [
                    {
                        "name": "api check",
                        "status": "skipped",
                        "detail": "restore or migration checks failed first",
                    }
                ]
            else:
                api_checks, api_problems = run_api_check(
                    api, postgres, args.main_database, timings, args.api_timeout
                )
                problems += api_problems
    except DRILL_ERRORS as error:
        failure = error
    finally:
        phase = "cleanup"
        with cleanup_step(problems, "drill cleanup failed"):
            problems += clean_up(work, postgres, api)
        phase = "report"
    if stop_error is not None:
        problems.append(f"drill stopped: {describe(stop_error)}")
    if failure is not None and (stop_error is None or not isinstance(failure, StopNow)):
        problems.append(f"drill stopped: {describe(failure)}")
    summary, passed = render_summary(
        environment,
        results,
        timings,
        args.max_seconds,
        problems,
        api_checks,
        backup,
        rehearsal,
    )
    try:
        try:
            print(summary)
        finally:
            target = os.environ.get("GITHUB_STEP_SUMMARY")
            if target:
                with open(target, "a") as output:
                    output.write(summary)
    finally:
        if args.result_file:
            report = {
                "passed": passed,
                "backup": backup,
                "timings": timings,
                "databases": results,
            }
            if api_checks is not None:
                report["api_checks"] = api_checks
            if rehearsal is not None:
                report["rehearsal"] = rehearsal
            Path(args.result_file).write_text(json.dumps(report, indent=2) + "\n")
    return 0 if passed else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=["staging", "production"])
    parser.add_argument(
        "--pick",
        choices=PICKS,
        default="newest",
        help="newest: the latest backup, fresh and at the code heads (default); "
        "oldest: the oldest complete set still kept",
    )
    parser.add_argument(
        "--heads", required=True, help="JSON map of version table to code head"
    )
    parser.add_argument(
        "--floors", help="JSON map of database to table to minimum rows"
    )
    parser.add_argument(
        "--source-dir", help="Read backups from a local directory (tests)"
    )
    parser.add_argument(
        "--result-file", help="Write counts and timings as JSON (no row contents)"
    )
    parser.add_argument(
        "--image",
        help="PostgreSQL image (default: CORE_POSTGRES_IMAGE or PostgreSQL 18; for a "
        "rehearsal always the version that production runs)",
    )
    parser.add_argument("--tmpfs-size", default=DEFAULT_TMPFS_SIZE)
    parser.add_argument("--memory", default=DEFAULT_MEMORY)
    parser.add_argument("--max-seconds", type=int, default=DEFAULT_MAX_SECONDS)
    parser.add_argument("--max-age-hours", type=int, default=DEFAULT_MAX_AGE_HOURS)
    parser.add_argument(
        "--max-download-mib",
        type=int,
        default=DEFAULT_MAX_DOWNLOAD_MIB,
        help="Refuse a backup set larger than this, before downloading it",
    )
    parser.add_argument("--non-alembic", default=DEFAULT_NON_ALEMBIC)
    parser.add_argument(
        "--required",
        default=",".join(DAILY_REQUIRED),
        help="Databases that must have a recent daily dump",
    )
    parser.add_argument(
        "--api-check",
        action="store_true",
        help="Also start the API image against the restored databases (opt-in)",
    )
    parser.add_argument(
        "--api-image", help="API image to start; required with --api-check"
    )
    parser.add_argument("--api-timeout", type=int, default=DEFAULT_API_TIMEOUT)
    parser.add_argument(
        "--rehearse-image", help="Rehearse the next API image's migrations by digest"
    )
    parser.add_argument(
        "--max-revision-seconds", type=int, default=DEFAULT_MAX_REVISION_SECONDS
    )
    parser.add_argument("--main-database", default=DEFAULT_MAIN_DATABASE)
    parser.add_argument(
        "--age-identity",
        help="age private key file, to decrypt encrypted backups before restoring. "
        "Scheduled CI runs have none: they only check the age header",
    )
    args = parser.parse_args(argv)
    if args.rehearse_image is not None:
        if args.image not in (None, REHEARSAL_POSTGRES_IMAGE):
            parser.error("--rehearse-image chooses the PostgreSQL image itself")
        args.image = REHEARSAL_POSTGRES_IMAGE
    elif args.image is None:
        args.image = os.environ.get("CORE_POSTGRES_IMAGE", DEFAULT_IMAGE)
    if args.rehearse_image is None and args.image not in ALLOWED_POSTGRES_IMAGES:
        # The drill holds the production backup, so it only ever runs a reviewed
        # image (#3426). Checked before any docker command.
        parser.error(
            "--image must be one of the pinned PostgreSQL images: "
            + ", ".join(sorted(ALLOWED_POSTGRES_IMAGES))
        )
    if args.max_revision_seconds <= 0:
        parser.error("--max-revision-seconds must be a positive whole number")
    if args.rehearse_image is not None:
        if not REHEARSAL_IMAGE.fullmatch(args.rehearse_image):
            parser.error("--rehearse-image needs an image by sha256 digest")
        if args.api_check or args.pick != "newest" or args.environment != "production":
            parser.error(
                "--rehearse-image needs production and --pick newest without --api-check"
            )
    if args.api_check and not args.api_image:
        parser.error("--api-check requires --api-image")
    if args.api_check and args.pick == "oldest":
        # The release's API needs its own schema; an old copy is behind it.
        parser.error("--api-check needs --pick newest")
    # A core file of the drill, aws, age or docker could hold a key or restored data.
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    return drill(args)


if __name__ == "__main__":
    sys.exit(main())
