"""Each container gets only the environment names its code reads (#2373).

``infra/docker/docker-compose.deploy.yml`` hands the API image's services
(``prestart``, ``api``, ``worker``, ``nhc-worker``) their environment by name. A name
that no settings class reads is dead weight, and a secret that a service never
reads is exposure for nothing: a bug or an image escape in that container would
hand it over. This test keeps the lists honest:

* every name a service sets is read by a pydantic settings class under ``src`` (the
  env name is the class's ``env_prefix`` plus the field name) or is in
  ``DIRECT_READS`` with the reason it is read some other way;
* the two arq workers get no name whose only readers live in modules the worker
  never imports (the contact forms are API-only);
* the two arq workers never get a secret in ``WORKER_NEVER``: secrets that only
  check an incoming request (sign-in, bot checks, probes, webhook signatures).

What this does not prove: a secret read by a settings class the worker also
imports passes the import check even if no worker job uses it. Such a secret is
kept off the worker only by ``WORKER_NEVER``; add it there when you find one.

Pure source analysis: nothing is imported from ``src``, so no settings are built.
"""

from __future__ import annotations

import ast
import fnmatch
import re
from pathlib import Path

import pytest
import yaml

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parents[2]
SRC = API_ROOT / "src"
COMPOSE = REPO_ROOT / "infra" / "docker" / "docker-compose.deploy.yml"

SERVICES = ("prestart", "api", "worker", "nhc-worker")
WORKER_ENTRYPOINTS = {
    "worker": "src.worker.main",
    "nhc-worker": "src.nhc.worker",
}

# Names a service sets that no settings class reads, each with the reason it stays.
# A name that is read nowhere may be added only with a proof in the reason.
DIRECT_READS: dict[str, str] = {
    "SENTRY_RELEASE": "src/telemetry.py and src/operations/router.py: os.environ",
    "EREGISTER_DB_NAME": (
        "src/eregister/migrations/env.py and scripts/*.py: os.environ (target check)"
    ),
    "WXPRODUCTS_DB_NAME": "src/wxproducts/migrations/env.py: os.environ (target check)",
    "WEB_CONCURRENCY": "uvicorn reads it for its worker count (Dockerfile.prod CMD)",
    "DOMAIN": (
        "read by nothing in apps/api/fastapi (docs/env.md); kept because "
        "scripts/guardrails/dev-parity.test.mjs pins it in DEPLOY_ONLY_ENV, an "
        "owner-merge file. Remove both together."
    ),
}

# Names that never belong on an arq worker, whatever else changes: each one only
# checks an incoming HTTP request, which a worker never serves.
WORKER_NEVER = re.compile(
    r"(SSO_CLIENT_SECRET"  # SSO sign-in of each web app
    r"|TRUSTED_WEB_SECRET"  # web-to-API visitor address header
    r"|GOOGLE_CLIENT_SECRET"  # sign-in code exchange (src/auth)
    r"|TURNSTILE_SECRET_KEY"  # bot check on public forms (src/turnstile.py)
    r"|MONITORING_PROBE_TOKEN"  # probe auth (src/monitoring)
    r"|WXWATCH_INGEST_TOKEN|WXWATCH_RECEIVER_TOKEN"  # src/wxwatch/ingestion.py
    # Inbound webhook signatures: Resend, billing, payments and Stripe Connect.
    # None of these is read by a worker job (outbound webhooks sign with per-org
    # secrets kept in the database).
    r"|_WEBHOOK_SECRET)"
)


def _module_name(path: Path) -> str:
    parts = list(path.relative_to(API_ROOT).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def _source_modules() -> dict[str, Path]:
    modules: dict[str, Path] = {}
    for path in SRC.rglob("*.py"):
        rel = path.relative_to(SRC).parts
        if "tests" in rel or "migrations" in rel:
            continue
        modules[_module_name(path)] = path
    return modules


def settings_names() -> dict[str, set[str]]:
    """Env name -> modules whose BaseSettings classes read it."""
    names: dict[str, set[str]] = {}
    for module, path in _source_modules().items():
        for cls in ast.walk(ast.parse(path.read_text())):
            if not isinstance(cls, ast.ClassDef):
                continue
            if not any(
                getattr(base, "id", getattr(base, "attr", "")) == "BaseSettings"
                for base in cls.bases
            ):
                continue
            prefix = ""
            for stmt in cls.body:
                if isinstance(stmt, ast.Assign) and any(
                    getattr(t, "id", "") == "model_config" for t in stmt.targets
                ):
                    for kw in getattr(stmt.value, "keywords", []):
                        if kw.arg == "env_prefix":
                            prefix = ast.literal_eval(kw.value)
            for stmt in cls.body:
                if isinstance(stmt, ast.AnnAssign) and isinstance(
                    stmt.target, ast.Name
                ):
                    # No class sets validation_alias or alias; fail loudly if one does.
                    if isinstance(stmt.value, ast.Call):
                        for kw in stmt.value.keywords:
                            assert kw.arg not in ("validation_alias", "alias"), (
                                f"{module}.{cls.name}.{stmt.target.id}: teach "
                                "settings_names() about aliases"
                            )
                    names.setdefault((prefix + stmt.target.id).upper(), set()).add(
                        module
                    )
    return names


def _imports(module: str, path: Path, known: dict[str, Path]) -> set[str]:
    tree = ast.parse(path.read_text())
    package = module if path.name == "__init__.py" else module.rpartition(".")[0]
    # Module paths written as strings are followed in every module (domain
    # manifests, and the startup and outbox handler lists in src/worker/main.py).
    # A domain manifest names its API routers as strings too; those are not the
    # worker's imports.
    skipped: set[int] = set()
    if path.name == "register.py":
        for call in ast.walk(tree):
            if isinstance(call, ast.Call) and getattr(call.func, "id", "") == "Mount":
                skipped.update(id(n) for n in ast.walk(call))
    found: set[str] = set()
    for node in ast.walk(tree):
        if id(node) in skipped:
            continue
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level:
                keep = package.split(".")
                keep = keep[: len(keep) - (node.level - 1)]
                base = ".".join([*keep, *([node.module] if node.module else [])])
            found.add(base)
            found.update(f"{base}.{alias.name}" for alias in node.names)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            match = re.fullmatch(r"(src(?:\.\w+)+)(?::\w+)?", node.value)
            if match:
                found.add(match.group(1))
    return {name for name in found if name in known}


def import_closure(entrypoint: str) -> set[str]:
    """Modules reachable from ``entrypoint`` through imports (also inside functions)
    and the module paths a domain manifest names, excluding its routers."""
    known = _source_modules()
    seen: set[str] = set()
    todo = [entrypoint]
    while todo:
        module = todo.pop()
        if module in seen or module not in known:
            continue
        seen.add(module)
        parts = module.split(".")
        todo.extend(".".join(parts[:i]) for i in range(1, len(parts)))
        todo.extend(_imports(module, known[module], known))
    return seen


def compose_env(service: str) -> list[str]:
    compose = yaml.safe_load(COMPOSE.read_text())
    definition = compose["services"][service]
    # An env_file would hand over names this test cannot see.
    assert "env_file" not in definition, (
        f"{service} uses env_file: teach compose_env() to read it"
    )
    return list(definition["environment"])


def unread_names(names: list[str], read: set[str], direct: set[str]) -> list[str]:
    return sorted(name for name in names if name not in read and name not in direct)


def worker_only_in_unreachable_modules(service: str) -> list[str]:
    reachable = import_closure(WORKER_ENTRYPOINTS[service])
    readers = settings_names()
    return sorted(
        name
        for name in compose_env(service)
        if name in readers and not (readers[name] & reachable)
    )


@pytest.mark.parametrize("service", SERVICES)
def test_service_sets_only_names_the_code_reads(service: str) -> None:
    unread = unread_names(
        compose_env(service), set(settings_names()), set(DIRECT_READS)
    )
    assert not unread, (
        f"{service} sets {unread}, which no settings class reads. Remove them from "
        "docker-compose.deploy.yml, or add a direct read to DIRECT_READS with its reason."
    )


def test_direct_reads_are_still_set_somewhere() -> None:
    set_somewhere = {name for service in SERVICES for name in compose_env(service)}
    stale = sorted(set(DIRECT_READS) - set_somewhere)
    assert not stale, f"DIRECT_READS lists names no service sets any more: {stale}"


def test_direct_reads_are_not_settings_fields() -> None:
    overlap = sorted(set(DIRECT_READS) & set(settings_names()))
    assert not overlap, (
        f"{overlap} are settings fields now: drop them from DIRECT_READS"
    )


@pytest.mark.parametrize("service", sorted(WORKER_ENTRYPOINTS))
def test_worker_gets_no_name_only_the_api_reads(service: str) -> None:
    only_api = worker_only_in_unreachable_modules(service)
    assert not only_api, (
        f"{service} sets {only_api}, read only by modules it never imports: "
        "remove them from its environment in docker-compose.deploy.yml."
    )
    never = [n for n in compose_env(service) if WORKER_NEVER.search(n)]
    assert not never, f"{service} must not receive {never}"


def test_five_settings_for_wis2box_arrive_empty_where_nobody_filled_them_in() -> None:
    """The bucket and the topic have a default, and empty means that default. What empty
    means for each of them is tested in ``test_eregister_wis2box_files.py``: look there
    before one more is handed over."""
    assert set(
        re.findall(r"^ +(WIS2BOX_\w+): \$\{\1:-\}$", COMPOSE.read_text(), re.M)
    ) == {
        "WIS2BOX_S3_ENDPOINT_URL",
        "WIS2BOX_S3_ACCESS_KEY_ID",
        "WIS2BOX_S3_SECRET_ACCESS_KEY",
        "WIS2BOX_S3_BUCKET",
        "WIS2BOX_TOPIC_HIERARCHY",
    }


def test_unread_name_is_reported() -> None:
    assert unread_names(["MADE_UP_NAME", "SECRET_KEY"], {"SECRET_KEY"}, set()) == [
        "MADE_UP_NAME"
    ]
    assert unread_names(["WEB_CONCURRENCY"], set(), {"WEB_CONCURRENCY"}) == []


def test_closure_separates_api_only_settings() -> None:
    reachable = import_closure("src.worker.main")
    readers = settings_names()
    assert "src.contact_forms.config" not in reachable
    assert "src.contact_forms.config" in readers["MBIA_CONTACT_RECIPIENT"]
    assert "src.cap.config" in reachable
    assert "src.push.config" in reachable


def _segments_match(pattern: list[str], parts: list[str]) -> bool:
    """Match path segments the way Docker does: `*` and `?` stay in one segment
    (Go filepath.Match), a `**` segment stands for any number of segments."""
    if not pattern:
        return not parts
    head, rest = pattern[0], pattern[1:]
    if head == "**":
        return any(_segments_match(rest, parts[i:]) for i in range(len(parts) + 1))
    return (
        bool(parts)
        and fnmatch.fnmatchcase(parts[0], head)
        and _segments_match(rest, parts[1:])
    )


def _ignored(patterns: list[str], name: str) -> bool:
    """Last matching rule wins; a rule matches the path or any parent folder."""
    ignored = False
    parts = name.split("/")
    for raw in patterns:
        pattern = raw.strip()
        if not pattern or pattern.startswith("#"):
            continue
        negate = pattern.startswith("!")
        pattern = pattern.removeprefix("!").strip("/")
        segments = pattern.split("/")
        if any(
            _segments_match(segments, parts[:end]) for end in range(1, len(parts) + 1)
        ):
            ignored = not negate
    return ignored


@pytest.mark.parametrize(
    "ignore_file",
    [
        REPO_ROOT / ".dockerignore",
        API_ROOT / ".dockerignore",
        API_ROOT / "Dockerfile.dockerignore",
        API_ROOT / "Dockerfile.prod.dockerignore",
    ],
    ids=lambda p: str(p.relative_to(REPO_ROOT)),
)
def test_dockerignore_keeps_env_files_out_of_the_image(ignore_file: Path) -> None:
    patterns = ignore_file.read_text().splitlines()
    for name in (
        ".env",
        ".env.local",
        ".env.production",
        ".env.staging.local",
        "apps/web/gms/.env.local",
        "src/.env",
        "infra/production.env",
    ):
        assert _ignored(patterns, name), (
            f"{ignore_file.name} lets {name} into the image"
        )


def test_ignored_matches_docker_depth_rules() -> None:
    assert _ignored(["**/.env.*"], "apps/web/gms/.env.local")
    assert not _ignored([".env.*"], "apps/web/gms/.env.local")
    assert _ignored([".env.*"], ".env.local")
    assert not _ignored([".env", "!.env"], ".env")


@pytest.mark.parametrize(
    "ignore_file",
    [
        API_ROOT / "Dockerfile.dockerignore",
        API_ROOT / "Dockerfile.prod.dockerignore",
    ],
    ids=lambda p: p.name,
)
def test_gms_ingest_reinclude_keeps_safety_exclusions(ignore_file: Path) -> None:
    patterns = ignore_file.read_text().splitlines()
    base = "scripts/gms-ingest/src/gms_ingest"
    for name in (
        f"{base}/.env",
        f"{base}/.env.local",
        f"{base}/local.env",
        f"{base}/db.dump",
        f"{base}/cache.sqlite",
        f"{base}/cache.sqlite3-wal",
        f"{base}/backups/old.py",
        "scripts/gms-ingest/src/backups/x.txt",
        f"{base}/server.pem",
        f"{base}/tls.key",
        f"{base}/client.p12",
        f"{base}/id_rsa",
        f"{base}/id_ed25519.pub",
        "apps/api/fastapi/src/certs/server.pem",
        "apps/api/fastapi/seed/signing.key",
    ):
        assert _ignored(patterns, name), f"{ignore_file.name} lets {name} in"
    for name in (
        f"{base}/main.py",
        f"{base}/sub/module.py",
        "scripts/gms-ingest/pyproject.toml",
    ):
        assert not _ignored(patterns, name), f"{ignore_file.name} drops {name}"


@pytest.mark.parametrize(
    "ignore_file",
    [
        API_ROOT / "Dockerfile.dockerignore",
        API_ROOT / "Dockerfile.prod.dockerignore",
    ],
    ids=lambda p: p.name,
)
def test_no_reinclude_after_the_safety_block(ignore_file: Path) -> None:
    """The last matching rule wins, so a `!` rule below the safety block would
    let secrets, keys or database files back into the image."""
    lines = [line.strip() for line in ignore_file.read_text().splitlines()]
    start = lines.index("**/.env")
    late = [line for line in lines[start:] if line.startswith("!")]
    assert not late, f"{ignore_file.name} re-includes after the safety block: {late}"


def test_api_image_ignore_files_stay_identical() -> None:
    """Development and production images copy the same files."""
    assert (API_ROOT / "Dockerfile.dockerignore").read_text() == (
        API_ROOT / "Dockerfile.prod.dockerignore"
    ).read_text()


def test_ignored_handles_double_star_in_the_middle() -> None:
    assert _ignored(["a/**/b"], "a/b")
    assert _ignored(["a/**/b"], "a/x/y/b")
    assert not _ignored(["a/**/b"], "a/x/c")
    assert _ignored(["**/backups/"], "src/backups/f.py")
    assert not _ignored(["x/**/*.dump", "!x/**"], "x/y/f.dump")
