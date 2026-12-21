#!/usr/bin/env python3
"""Check each required off-host store independently of its backup host."""

import datetime
import json
import os
from pathlib import Path
import subprocess
import sys

WEATHER_STORES = {
    "surface-files",
    "wis2box-config",
    "wis2box-auth",
    "mosquitto-config",
    "grafana",
    "prometheus",
    "loki",
    "surface-postgres",
    "elasticsearch",
    "minio",
}


FILE_ARCHIVES = WEATHER_STORES - {"surface-postgres", "elasticsearch", "minio"}


def require_encrypted(marker, names, everything=False):
    """Listed archives are age files and no plaintext archive remains (#3486).

    Keys are <environment>/<kind>/<batch>/<path>. A plaintext suffix is rejected
    at any depth; only elasticsearch/ and minio/ are exempt from that rule, and
    they are rejected in turn as unencrypted snapshot or object copies (#3678).
    Each required archive must sit at the batch root exactly.
    """
    keys = [item["key"] for item in marker["artifacts"]]
    plain = (".tar.gz", ".sqlite", ".dump")
    exempt = ("elasticsearch", "minio")
    for key in keys:
        top = key.split("/")[3:4]
        if (everything and not key.endswith(".age")) or (
            not set(top) & set(exempt) and key.endswith(plain)
        ):
            raise ValueError("Backup contains an unencrypted archive")
    if any(set(key.split("/")[3:4]) & set(exempt) for key in keys):
        raise ValueError("Backup contains unencrypted snapshot or object copies")
    for name in names:
        if not any(
            len(key.split("/")) == 4 and key.split("/")[3] == name for key in keys
        ):
            raise ValueError("Encrypted archive is missing")


def check_marker(marker, environment, kind, now):
    completed = datetime.datetime.fromisoformat(
        marker.get("snapshot_at", marker["completed_at"])
    )
    if completed.tzinfo is None:
        raise ValueError("Backup timestamp must include a timezone")
    age = now - completed
    if (
        marker["environment"] != environment
        or age.total_seconds() < 0
        or age > datetime.timedelta(hours=24)
    ):
        raise ValueError("Backup is invalid or older than 24 hours")
    if kind == "core":
        names = [item["database"] for item in marker["databases"]]
        if environment not in {"staging", "production"}:
            raise ValueError("Invalid backup environment")
        config = dict(
            line.split("=", 1)
            for line in (
                Path(__file__).resolve().parents[2] / f"infra/docker/{environment}.env"
            )
            .read_text()
            .splitlines()
            if line and not line.startswith("#")
        )
        expected = [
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
        if (
            sorted(names) != sorted(expected)
            or len(set(names)) != len(expected)
            or "app_test" in names
            or marker.get("absent_before_provisioning")
        ):
            raise ValueError("Core database coverage is incomplete")
    elif kind == "weather":
        if set(marker["stores"]) != WEATHER_STORES or not marker["artifacts"]:
            raise ValueError("Weather coverage is incomplete")
        require_encrypted(
            marker,
            [f"{name}.tar.gz.age" for name in sorted(FILE_ARCHIVES)]
            + ["surface.dump.age", "elasticsearch.tar.gz.age", "minio.tar.gz.age"],
        )
    elif kind in {"objects", "sutron", "cms-media"}:
        if marker["kind"] != kind or not isinstance(marker["artifacts"], list):
            raise ValueError("File backup marker is invalid")
        if kind == "sutron" and (not marker["tables"] or len(marker["artifacts"]) != 2):
            raise ValueError("Sutron archive coverage is incomplete")
        if kind == "cms-media" and len(marker["artifacts"]) != 1:
            raise ValueError("CMS media archive coverage is incomplete")
        if kind == "objects" and not isinstance(marker["objects"], dict):
            raise ValueError("Object inventory is missing")
        names = {
            "sutron": ["archive.sqlite.age", "handoff.tar.gz.age"],
            "cms-media": ["media.tar.gz.age"],
        }.get(kind, [])
        require_encrypted(marker, names, everything=True)
    else:
        raise ValueError("Unknown backup kind")


def main():
    environment = sys.argv[1]
    kinds = sys.argv[2:] or ["core"]
    if environment not in {"staging", "production"} or set(kinds) - {
        "core",
        "weather",
        "objects",
        "sutron",
        "cms-media",
    }:
        raise ValueError("Invalid environment or backup kind")
    for kind in kinds:
        result = subprocess.run(
            [
                "aws",
                "s3",
                "cp",
                f"s3://{os.environ['DO_SPACES_BUCKET']}/{environment}/{kind}/latest-success.json",
                "-",
                "--endpoint-url",
                os.environ["DO_SPACES_ENDPOINT"],
                "--only-show-errors",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        check_marker(
            json.loads(result.stdout),
            environment,
            kind,
            datetime.datetime.now(datetime.UTC),
        )
        print(f"{environment}: complete {kind} backup is within 24 hours")


if __name__ == "__main__":
    try:
        main()
    except (
        KeyError,
        IndexError,
        TypeError,
        ValueError,
        OSError,
        subprocess.CalledProcessError,
    ):
        print(
            "Backup freshness check failed; inspect the corresponding off-host completion marker",
            file=sys.stderr,
        )
        sys.exit(1)
