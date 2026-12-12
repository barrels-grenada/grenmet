#!/usr/bin/env python3
"""CI entry point for environment-scoped core backup and isolated restore drills."""

import argparse
from datetime import datetime, timezone, timedelta
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


class MaintenanceFailure(ValueError):
    """A failure with a fixed, safe category chosen in code, never from exception text."""

    def __init__(self, category):
        super().__init__(category)
        self.category = category


def failure_category(error):
    """Fixed category for the log and the report; unknown errors get a generic one."""
    if isinstance(error, MaintenanceFailure):
        return error.category
    if isinstance(error, subprocess.CalledProcessError):
        return "docker"
    if isinstance(error, OSError):
        return "filesystem"
    return "configuration"


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


LEGACY_DATA = "/var/lib/postgresql/data"

# The restore container gets a fixed memory cap and no swap. Postgres is told to
# stay well inside it. The defaults (128 MB shared_buffers, 64 MB
# maintenance_work_mem) are too generous for a pg_restore of a few hundred MB:
# one session, sequential index builds, no concurrent readers. The values below
# are smaller than the defaults and leave room for the in-memory data directory. The host must have the cap
# plus a margin available so the check never squeezes the live services (#1582).
RESTORE_MEMORY_MIB = 768
RESTORE_MARGIN_MIB = 256
RESTORE_POSTGRES_ARGS = [
    "postgres",
    "-c",
    "shared_buffers=64MB",
    "-c",
    "maintenance_work_mem=32MB",
    "-c",
    "max_connections=5",
    "-c",
    "work_mem=4MB",
    "-c",
    "wal_buffers=1MB",
]


def data_mounts(image):
    """Memory-only data storage for the restore container, whatever the major.

    Docker puts a disk-backed anonymous volume at every path the image declares
    unless something is mounted exactly there. PostgreSQL 17 declares
    /var/lib/postgresql/data; 18 declares /var/lib/postgresql, keeps its data in
    18/docker below it, and refuses to start with a mount at .../data. So every
    declared path gets a tmpfs, and PGDATA is moved into a subdirectory only for the
    17 layout (the tmpfs mount point itself is not an empty directory initdb accepts).
    """
    declared = (
        json.loads(
            run(
                [
                    "docker",
                    "image",
                    "inspect",
                    "--format",
                    "{{json .Config.Volumes}}",
                    image,
                ],
                capture_output=True,
                text=True,
            ).stdout.strip()
            or "null"
        )
        or {}
    )
    if not declared:
        raise MaintenanceFailure("docker: image")
    mounts = []
    for path in sorted(declared):
        mounts += ["--tmpfs", f"{path}:rw,size=1073741824"]
    if LEGACY_DATA in declared:
        mounts += ["--env", f"PGDATA={LEGACY_DATA}/pgdata"]
    return mounts


def inventory(environment):
    config = dict(
        line.split("=", 1)
        for line in (ROOT / f"infra/docker/{environment}.env").read_text().splitlines()
        if line and not line.startswith("#")
    )
    return [
        config[key]
        for key in (
            "POSTGRES_DB",
            "WXWATCH_DB_NAME",
            "WXPRODUCTS_DB_NAME",
            "JANITORIAL_DB_NAME",
            "TRANSPORT_DB_NAME",
            "EREGISTER_DB_NAME",
            "CMS_DB_NAME",
        )
    ]


# First bytes of every age file addressed to an X25519 recipient.
AGE_HEADER = b"age-encryption.org/v1\n-> X25519 "


def validate_manifest(manifest, environment, now):
    if manifest.get("environment") != environment or manifest.get(
        "absent_before_provisioning"
    ):
        raise MaintenanceFailure("manifest: environment")
    try:
        completed = datetime.fromisoformat(manifest["completed_at"])
        rows = manifest["databases"]
        databases = sorted(row["database"] for row in rows)
    except (KeyError, TypeError, ValueError):  # fmt: skip
        raise MaintenanceFailure("manifest: invalid") from None
    if completed.tzinfo is None:
        raise MaintenanceFailure("manifest: invalid")
    if completed > now or now - completed > timedelta(hours=26):
        raise MaintenanceFailure("manifest: stale")
    if databases != sorted(inventory(environment)):
        raise MaintenanceFailure("manifest: inventory")
    batches = set()
    for row in rows:
        match = re.fullmatch(
            rf"{environment}/core/([0-9]{{8}}T[0-9]{{6}}Z-[0-9a-f]{{8}})/([a-zA-Z_][a-zA-Z0-9_]*)\.dump(?:\.age)?",
            str(row.get("key")),
        )
        if (
            not match
            or match[2] != row["database"]
            or type(row.get("bytes")) is not int
            or row["bytes"] <= 0
        ):
            raise MaintenanceFailure("manifest: object")
        batches.add(match[1])
    if len(batches) != 1:
        raise MaintenanceFailure("manifest: batch")
    return rows


def restore(environment, project):
    bucket, endpoint = os.environ["DO_SPACES_BUCKET"], os.environ["DO_SPACES_ENDPOINT"]

    def download(key, path):
        try:
            run(
                [
                    "aws",
                    "s3",
                    "cp",
                    f"s3://{bucket}/{key}",
                    str(path),
                    "--endpoint-url",
                    endpoint,
                    "--only-show-errors",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
        except subprocess.CalledProcessError:
            raise MaintenanceFailure("download") from None

    with tempfile.TemporaryDirectory(prefix="grenmet-restore-") as temporary:
        directory = Path(temporary)
        marker = directory / "manifest.json"
        download(f"{environment}/core/latest-success.json", marker)
        try:
            manifest = json.loads(marker.read_text())
        except ValueError:
            raise MaintenanceFailure("manifest: invalid") from None
        if not isinstance(manifest, dict):
            raise MaintenanceFailure("manifest: invalid")
        rows = validate_manifest(manifest, environment, datetime.now(timezone.utc))
        required = max(5 * 1024**3, sum(row["bytes"] for row in rows) * 10)
        memory = dict(
            line.split(":", 1)
            for line in Path("/proc/meminfo").read_text().splitlines()
        )
        needed_mib = RESTORE_MEMORY_MIB + RESTORE_MARGIN_MIB
        available_mib = int(memory["MemAvailable"].split()[0]) // 1024
        if available_mib < needed_mib:
            # The report is a public artifact: the category stays fixed and the
            # numbers go to stderr (the server log) only.
            print(
                f"capacity: memory: need {needed_mib} MiB available, have {available_mib} MiB",
                file=sys.stderr,
            )
            raise MaintenanceFailure("capacity: memory")
        if shutil.disk_usage(directory).free < required:
            raise MaintenanceFailure("capacity: disk")
        containers = run(
            [
                "docker",
                "ps",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={project}",
                "--filter",
                "label=com.docker.compose.service=db",
            ],
            capture_output=True,
            text=True,
        ).stdout.split()
        if len(containers) != 1:
            raise MaintenanceFailure("docker: source container")
        image = run(
            ["docker", "inspect", "-f", "{{.Image}}", containers[0]],
            capture_output=True,
            text=True,
        ).stdout.strip()
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", image):
            raise MaintenanceFailure("docker: image")
        sealed = set()
        for row in rows:
            encrypted = row["key"].endswith(".age")
            target = directory / (
                f"{row['database']}.dump" + (".age" if encrypted else "")
            )
            download(row["key"], target)
            if target.stat().st_size != row["bytes"]:
                raise MaintenanceFailure("download: size")
            if encrypted:
                # Encrypted since #2356: this job has no private key, so it can only
                # prove the object is a real age file. The owner's monthly manual
                # decrypt test covers the restore (docs/operations/restore-drill.md).
                with target.open("rb") as source:
                    if source.read(len(AGE_HEADER)) != AGE_HEADER:
                        raise MaintenanceFailure("download: not an age file")
                sealed.add(row["database"])
        if sealed:
            print(f"{len(sealed)} encrypted backup(s) checked by header only; not restored")
        if len(sealed) == len(rows):
            # Nothing can be restored without the private key: start no container.
            return restore_result(len(rows) - len(sealed), len(sealed))
        password_file = directory / "container.conf"
        password_file.write_text(f"POSTGRES_PASSWORD={secrets.token_hex(32)}\n")
        password_file.chmod(0o600)
        name = f"grenmet-restore-{environment}-{secrets.token_hex(6)}"
        try:
            run(
                [
                    "docker",
                    "run",
                    "-d",
                    "--name",
                    name,
                    "--label",
                    "grenmet.restore=true",
                    "--label",
                    "grenmet.restore.owner=monitoring-maintenance",
                    "--label",
                    f"grenmet.restore.environment={environment}",
                    "--label",
                    f"grenmet.restore.run={os.environ.get('GITHUB_RUN_ID', 'local')}",
                    "--network",
                    "none",
                    "--memory",
                    f"{RESTORE_MEMORY_MIB}m",
                    "--memory-swap",
                    f"{RESTORE_MEMORY_MIB}m",
                    "--oom-score-adj",
                    "1000",
                    "--cpus",
                    "1",
                    "--env-file",
                    str(password_file),
                    *data_mounts(image),
                    "--health-cmd",
                    "pg_isready -U postgres",
                    "--health-interval",
                    "2s",
                    "--health-retries",
                    "30",
                    image,
                    *RESTORE_POSTGRES_ARGS,
                ],
                stdout=subprocess.DEVNULL,
            )
            import time

            for _ in range(60):
                if (
                    run(
                        ["docker", "inspect", "-f", "{{.State.Health.Status}}", name],
                        capture_output=True,
                        text=True,
                    ).stdout.strip()
                    == "healthy"
                ):
                    break
                time.sleep(2)
            else:
                raise MaintenanceFailure("docker: not ready")
            for index, row in enumerate(rows):
                if row["database"] in sealed:
                    continue
                database = f"restore_{index}"
                run(
                    ["docker", "exec", name, "createdb", "-U", "postgres", database],
                    capture_output=True,
                )
                with (directory / f"{row['database']}.dump").open("rb") as source:
                    run(
                        [
                            "docker",
                            "exec",
                            "-i",
                            name,
                            "pg_restore",
                            "-U",
                            "postgres",
                            "-d",
                            database,
                            "--exit-on-error",
                            "--no-owner",
                            "--no-privileges",
                        ],
                        stdin=source,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.PIPE,
                    )
                # Check schema presence without exporting records or private identifiers.
                count = run(
                    [
                        "docker",
                        "exec",
                        name,
                        "psql",
                        "-U",
                        "postgres",
                        "-d",
                        database,
                        "-Atc",
                        "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')",
                    ],
                    capture_output=True,
                    text=True,
                )
                if int(count.stdout.strip()) == 0:
                    raise MaintenanceFailure("restore: empty database")
        finally:
            run(
                ["docker", "rm", "-fv", name],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
    return restore_result(len(rows) - len(sealed), len(sealed))


def restore_result(restored, header_checked):
    """Report restored and header-only counts apart; only a restore is "verified"."""
    if restored == 0:
        status = "encrypted-not-restored"
    elif header_checked:
        status = "partially-restored"
    else:
        status = "verified"
    return {
        "databasesRestored": restored,
        "databasesHeaderChecked": header_checked,
        "status": status,
        "recordContentsExported": False,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["backup", "restore"])
    parser.add_argument(
        "--environment", choices=["staging", "production"], required=True
    )
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    project = "grenmet-staging" if args.environment == "staging" else "grenmet"
    report = {
        "owner": "gaa",
        "environment": args.environment,
        "operation": args.operation,
        "source": "github-actions",
        "release": os.environ.get("GITHUB_SHA", "unknown"),
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "status": "failed",
    }
    try:
        status = "verified"
        if args.operation == "backup":
            child_environment = dict(os.environ)
            child_environment.pop("BACKUP_HEARTBEAT_URL", None)
            try:
                run(
                    [
                        "python3",
                        str(ROOT / "scripts/production/backup-core.py"),
                        args.environment,
                        project,
                        str(ROOT / f"infra/docker/{args.environment}.env"),
                    ],
                    env=child_environment,
                )
            except subprocess.CalledProcessError:
                raise MaintenanceFailure("backup") from None
            report["backupStatus"] = "verified"
            report["heartbeatDelivery"] = "failed"
            if not os.environ.get("BACKUP_HEARTBEAT_URL"):
                raise MaintenanceFailure("backup: heartbeat")
            try:
                run(
                    [
                        "python3",
                        str(ROOT / "scripts/production/heartbeat.py"),
                        "BACKUP_HEARTBEAT_URL",
                    ]
                )
            except subprocess.CalledProcessError:
                raise MaintenanceFailure("backup: heartbeat") from None
            report["heartbeatDelivery"] = "accepted-by-provider"
        else:
            outcome = restore(args.environment, project)
            status = outcome.pop("status")
            report.update(outcome)
        report["status"] = status
    except Exception as error:
        report["failureCategory"] = failure_category(error)
        raise
    finally:
        report["completedAt"] = datetime.now(timezone.utc).isoformat()
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2) + "\n")
        args.report.with_suffix(".md").write_text(
            f"# {args.environment} {args.operation}\n\nStatus: {report['status']}\n\nSource: GitHub Actions. Window: {report['startedAt']} to {report['completedAt']}.\n\nRelease: {report['release']}. Database contents are excluded.\n"
        )


def entry():
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:  # fmt: skip
        raise SystemExit(
            f"Maintenance failed: {failure_category(error)}. No credentials or database contents are included in this report."
        ) from None


if __name__ == "__main__":
    entry()
