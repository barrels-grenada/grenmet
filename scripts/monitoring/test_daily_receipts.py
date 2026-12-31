import ast
import contextlib
import io
import json
import re
import stat
import subprocess
import tempfile
import unittest
import unittest.mock
from datetime import UTC, datetime, timedelta
from pathlib import Path

import daily_receipts

NOW = datetime(2026, 10, 31, 4, 50, tzinfo=UTC)
DB_ID = "a" * 64
REDIS_ID = "b" * 64
SECRET_TOKEN = "sntrys_fake_read_only_token_value"
SPACES_SECRET = "fake-spaces-secret-value"
ENV = {
    "PATH": "/usr/bin:/bin",
    "HOME": "/home/runner",
    "MONITORING_SENTRY_ORG": "grenmet",
    "MONITORING_SENTRY_PROJECT": "grenmet-staging",
    "MONITORING_SENTRY_TOKEN": SECRET_TOKEN,
    "MONITORING_SECRET_EXPIRY_DATES": "2026-11-10T00:00:00Z, 2027-06-01T00:00:00+00:00",
    "MONITORING_BACKUP_KINDS": "core",
    "MONITORING_SPACES_BUCKET": "grenmet-backups",
    "MONITORING_SPACES_ENDPOINT": "https://nyc3.digitaloceanspaces.com",
    "MONITORING_SPACES_KEY_ID": "fake-key-id",
    "MONITORING_SPACES_SECRET_KEY": SPACES_SECRET,
}
JOBS = (
    "process_cap_jobs|completed\n8000\nprocess_cap_jobs|failed\n2\n"
    "ingest_cap_feeds|completed\n288\nsend_notification_emails|completed\n2880\n"
    "run_notification_sweeps|completed\n1\n"
)


def api_counted_jobs():
    """Every job the API permits in its worker outcome counters."""
    path = daily_receipts.ROOT / "apps/api/fastapi/src/operational_metrics.py"
    # Read as text: the API needs a newer Python than the runner that tests this.
    source = path.read_text(encoding="utf-8")
    blocks = re.findall(
        r"^(?:JOBS =|COUNTED_JOBS = JOBS \|) frozenset\((.*?)^\)",
        source,
        re.MULTILINE | re.DOTALL,
    )
    if len(blocks) != 2:
        raise AssertionError("Expected baseline and additional worker counter names")
    return set().union(*(ast.literal_eval(block.strip()) for block in blocks))


def core_marker(environment="staging", age=timedelta(hours=3)):
    names = [
        value
        for key, value in daily_receipts.deploy_config(environment).items()
        if key
        in {
            "POSTGRES_DB",
            "WXWATCH_DB_NAME",
            "WXPRODUCTS_DB_NAME",
            "JANITORIAL_DB_NAME",
            "TRANSPORT_DB_NAME",
            "EREGISTER_DB_NAME",
            "CMS_DB_NAME",
        }
    ]
    return {
        "environment": environment,
        "completed_at": (NOW - age).isoformat(),
        "databases": [{"database": name} for name in names],
    }


class FakeRunner:
    def __init__(self, marker=None, redis=JOBS, psql="1,2\n", fail=()):
        self.calls = []
        self.marker = core_marker() if marker is None else marker
        self.redis = redis
        self.psql = psql
        self.fail = set(fail)

    def __call__(self, args, *, input_text=None, env=None, **_kwargs):
        self.calls.append({"args": args, "input": input_text, "env": env or {}})

        def done(stdout, code=0):
            return subprocess.CompletedProcess(args, code, stdout, "private stderr")

        if args[:2] == ["docker", "ps"]:
            service = args[-1].rsplit("=", 1)[1]
            if service in self.fail:
                return done("", 1)
            return done((DB_ID if service == "db" else REDIS_ID) + "\n")
        if args[:2] == ["docker", "exec"] and "psql" in args:
            return done(self.psql, 1 if "psql" in self.fail else 0)
        if args[:2] == ["docker", "exec"] and "redis-cli" in args:
            return done(self.redis)
        if args[0] == "aws":
            return done(json.dumps(self.marker), 1 if "aws" in self.fail else 0)
        raise AssertionError(f"unexpected command {args[0]}")


DUMP_DATABASES = (
    "app_prod",
    "wxwatch",
    "wxproducts",
    "janitorial",
    "transport",
    "eregister",
    "gms_cms",
)


HEALTH_CHECK = "/opt/grenmet/pitr/pitr-health.sh"


def dump_key(name, age, suffix=".dump.age"):
    taken = NOW - age
    return f"production/{taken:%Y/%m/%d}/{name}_{taken:%Y%m%d_%H%M%S}{suffix}"


def received(key, after=timedelta(minutes=2)):
    """The storage's time for a dump: some time after the one in its name."""
    stamp = re.search(r"_(\d{8}_\d{6})\.", key)
    if not stamp:
        return NOW.isoformat()
    taken = datetime.strptime(stamp[1], "%Y%m%d_%H%M%S").replace(tzinfo=UTC)
    return (taken + after).isoformat()


class DumpRunner(FakeRunner):
    """Answers `aws s3api list-objects-v2` with the nightly dump keys (#3403).

    `ages`, `sizes` and `uploads` (after the time in the name; also by full key) give
    single databases values of their own, `extra` adds [key, size] pairs, and `listing`
    replaces the answer (an exception is raised).
    """

    def __init__(
        self,
        age=timedelta(hours=3),
        skip=(),
        ages=None,
        sizes=None,
        uploads=None,
        extra=(),
        listing=None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self.age = age
        self.skip = set(skip)
        self.ages = ages or {}
        self.sizes = sizes or {}
        self.uploads = uploads or {}
        self.extra = list(extra)
        self.listing = listing

    def received(self, key):
        name = re.split(r"_\d{8}_", key.rsplit("/", 1)[-1])[0]
        after = self.uploads.get(name, timedelta(minutes=2))
        return received(key, self.uploads.get(key, after))

    def __call__(self, args, **kwargs):
        if args[:3] != ["aws", "s3api", "list-objects-v2"]:
            return super().__call__(args, **kwargs)
        self.calls.append({"args": args, "input": None, "env": kwargs.get("env") or {}})
        if "aws" in self.fail:
            return subprocess.CompletedProcess(args, 1, "", "private stderr")
        if isinstance(self.listing, Exception):
            raise self.listing
        if self.listing is not None:
            return subprocess.CompletedProcess(args, 0, self.listing, "")
        if args[args.index("--query") + 1] != "Contents[].[Key,Size,LastModified]":
            raise AssertionError("the listing must ask for names, sizes and times")
        prefix = args[args.index("--prefix") + 1]
        dumps = [
            [dump_key(name, self.ages.get(name, self.age)), self.sizes.get(name, 40960)]
            for name in DUMP_DATABASES
            if name not in self.skip
        ]
        dumps = [
            [key, size, self.received(key)]
            for key, size in [*dumps, *self.extra]
            if key.startswith(prefix)
        ]
        return subprocess.CompletedProcess(args, 0, json.dumps(dumps or None), "")


def fake_sentry(pages):
    calls = []

    def fetch(url, token):
        calls.append((url, token))
        if url.endswith("/projects/grenmet/grenmet-staging/"):
            return {"id": "42", "name": "must not be copied"}
        return pages.pop(0)

    fetch.calls = calls
    return fetch


class DailyReceiptTests(unittest.TestCase):
    def collect(self, runner=None, fetch=None, env=None):
        runner = runner or FakeRunner()
        fetch = fetch or fake_sentry(
            [[{"id": "1", "title": "secret title"}], [{"id": "1"}, {"id": "2"}]]
        )
        return (
            daily_receipts.collect("staging", env or ENV, runner, fetch, NOW),
            runner,
            fetch,
        )

    def test_every_source_is_complete_with_aggregate_counts_only(self):
        receipt, _runner, fetch = self.collect()
        self.assertEqual(receipt["environment"], "staging")
        self.assertEqual(
            receipt["sources"],
            {
                "sentry": {"complete": True, "failures": 2},
                "eregister-sends": {"complete": True, "failures": 3},
                "wis2-sends": {"complete": True, "failures": 3},
                "worker-jobs": {"complete": True, "failures": 2},
                "notification-sweeps": {"complete": True, "failures": 0},
                "secrets": {"complete": True, "failures": 1},
                "backups": {"complete": True, "failures": 0},
            },
        )
        text = json.dumps(receipt)
        for private in (SECRET_TOKEN, SPACES_SECRET, "secret title", "must not be"):
            self.assertNotIn(private, text)
        self.assertTrue(all(token == SECRET_TOKEN for _url, token in fetch.calls))

    def test_database_reads_use_the_read_only_role_and_fixed_sql(self):
        _receipt, runner, _fetch = self.collect()
        psql = [c for c in runner.calls if "psql" in c["args"]]
        self.assertEqual(len(psql), 2)
        for call in psql:
            args = call["args"]
            self.assertEqual(args[args.index("--username") + 1], "grenmet_monitor")
            # eregister_send is created by the main API migrations, so it lives
            # in the app database, not the separate eRegister database (#2244).
            self.assertEqual(args[args.index("--dbname") + 1], "app_staging")
            self.assertTrue(call["input"].startswith("BEGIN READ ONLY;"))
            self.assertIn("statement_timeout = '3s'", call["input"])
        self.assertIn("WHERE target = 'email'", psql[0]["input"])
        self.assertIn("WHERE target = 'wis2'", psql[1]["input"])
        ps = next(c for c in runner.calls if c["args"][:2] == ["docker", "ps"])
        self.assertIn("label=com.docker.compose.project=grenmet-staging", ps["args"])

    def test_send_check_reads_each_environments_app_database(self):
        for environment in ("staging", "production"):
            with self.subTest(environment=environment):
                config = daily_receipts.deploy_config(environment)
                runner = FakeRunner()
                daily_receipts.send_failures(environment, "email", ENV, runner)
                psql = next(c["args"] for c in runner.calls if "psql" in c["args"])
                database = psql[psql.index("--dbname") + 1]
                self.assertEqual(database, config["POSTGRES_DB"])
                self.assertNotEqual(database, config["EREGISTER_DB_NAME"])

    def test_send_check_without_an_app_database_name_is_unavailable(self):
        for config in ({"EREGISTER_DB_NAME": "eregister_staging"}, {"POSTGRES_DB": ""}):
            with (
                self.subTest(config=config),
                unittest.mock.patch.object(
                    daily_receipts, "deploy_config", return_value=config
                ),
                self.assertRaisesRegex(
                    daily_receipts.Unavailable, "^app database name unavailable$"
                ),
            ):
                daily_receipts.send_failures("staging", "email", ENV, FakeRunner())

    def test_redis_reads_only_the_previous_day_job_hash(self):
        _receipt, runner, _fetch = self.collect()
        redis = [c["args"] for c in runner.calls if "redis-cli" in c["args"]]
        self.assertTrue(redis)
        for args in redis:
            self.assertEqual(
                args[-2:], ["HGETALL", "telemetry:v1:staging:jobs:2026-10-30"]
            )

    def test_docker_and_aws_never_receive_unrelated_secrets(self):
        _receipt, runner, _fetch = self.collect()
        for call in runner.calls:
            values = " ".join(call["env"].values()) + " ".join(call["args"])
            self.assertNotIn(SECRET_TOKEN, values)
            if call["args"][0] == "docker":
                self.assertNotIn(SPACES_SECRET, values)
        aws = next(c for c in runner.calls if c["args"][0] == "aws")
        self.assertEqual(aws["env"]["AWS_SECRET_ACCESS_KEY"], SPACES_SECRET)
        self.assertIn(
            "s3://grenmet-backups/staging/core/latest-success.json", aws["args"]
        )

    def test_stale_backup_marker_is_a_failure_not_a_gap(self):
        runner = FakeRunner(marker=core_marker(age=timedelta(hours=30)))
        receipt, _, _ = self.collect(runner=runner)
        self.assertEqual(
            receipt["sources"]["backups"], {"complete": True, "failures": 1}
        )

    def dumps(self, runner):
        env = {**ENV, "MONITORING_BACKUP_KINDS": "dumps"}
        receipt = daily_receipts.collect(
            "production", env, runner, fake_sentry([[], []]), NOW
        )
        return receipt["sources"]["backups"]

    def test_fresh_nightly_dumps_of_every_database_pass(self):
        self.assertEqual(self.dumps(DumpRunner()), {"complete": True, "failures": 0})

    def test_stale_or_missing_nightly_dump_is_a_failure(self):
        self.assertEqual(
            self.dumps(DumpRunner(age=timedelta(hours=30))),
            {"complete": True, "failures": 1},
        )
        self.assertEqual(
            self.dumps(DumpRunner(skip=("gms_cms",))),
            {"complete": True, "failures": 1},
        )

    def test_a_missing_dump_of_any_one_database_is_a_failure(self):
        for name in DUMP_DATABASES:
            with self.subTest(name):
                self.assertEqual(
                    self.dumps(DumpRunner(skip=(name,))),
                    {"complete": True, "failures": 1},
                )

    def test_dumps_in_yesterdays_folder_still_count(self):
        # The check runs at 04:50 UTC. When the 02:00 backup is late or failed, the
        # newest dumps are from 14:00 the day before, in the previous day's folder.
        age = timedelta(hours=14)
        self.assertNotEqual((NOW - age).date(), NOW.date())
        self.assertEqual(
            self.dumps(DumpRunner(age=age)), {"complete": True, "failures": 0}
        )

    def test_dumps_count_for_24_hours_and_no_longer(self):
        limit = timedelta(hours=24)
        late = limit + timedelta(seconds=1)
        self.assertEqual(
            self.dumps(DumpRunner(age=limit)), {"complete": True, "failures": 0}
        )
        self.assertEqual(
            self.dumps(DumpRunner(age=late)), {"complete": True, "failures": 1}
        )
        for name in DUMP_DATABASES:
            with self.subTest(name):
                self.assertEqual(
                    self.dumps(DumpRunner(ages={name: late})),
                    {"complete": True, "failures": 1},
                )

    def test_a_dump_dated_more_than_five_minutes_ahead_is_a_failure(self):
        limit = timedelta(minutes=5)
        self.assertEqual(
            self.dumps(DumpRunner(ages={"wxwatch": -limit})),
            {"complete": True, "failures": 0},
        )
        for ahead in (limit + timedelta(seconds=1), timedelta(days=1)):
            for name in DUMP_DATABASES:
                # Next to a good dump: it must not count as the newest one either.
                extra = [[dump_key(name, -ahead), 40960]]
                with self.subTest(name, ahead=ahead):
                    self.assertEqual(
                        self.dumps(DumpRunner(extra=extra)),
                        {"complete": True, "failures": 1},
                    )

    def test_a_dump_filed_under_a_later_day_is_a_failure(self):
        later = dump_key("wxwatch", timedelta(hours=3)).replace("/10/31/", "/11/01/")
        for skip in ([], ["wxwatch"]):  # next to today's real dump, and without one
            with self.subTest(skip=skip):
                self.assertEqual(
                    self.dumps(DumpRunner(skip=skip, extra=[[later, 40960]])),
                    {"complete": True, "failures": 1},
                )
        # Taken before midnight and uploaded after it.
        late = dump_key("wxwatch", timedelta(hours=5)).replace("/10/30/", "/10/31/")
        self.assertEqual(
            self.dumps(DumpRunner(skip=["wxwatch"], extra=[[late, 40960]])),
            {"complete": True, "failures": 0},
        )

    def test_a_dump_must_be_uploaded_when_its_name_says(self):
        for after, failures in (
            (timedelta(minutes=-5), 0),
            (timedelta(minutes=-5, seconds=-1), 1),  # named ahead of its upload
            (timedelta(days=-3), 1),
            (timedelta(0), 0),
            (timedelta(hours=1), 0),
            (timedelta(hours=1, seconds=1), 1),  # replaced since
        ):
            for name in DUMP_DATABASES:
                with self.subTest(name, after=after):
                    self.assertEqual(
                        self.dumps(DumpRunner(uploads={name: after})),
                        {"complete": True, "failures": failures},
                    )
        # An older dump that was replaced, next to a good new one of the same database.
        for name in ("eregister", "scratch"):
            older = dump_key(name, timedelta(hours=40))
            for after, failures in (
                (timedelta(hours=1), 0),
                (timedelta(hours=30), 1),
            ):
                with self.subTest(older=name, after=after):
                    runner = DumpRunner(extra=[[older, 40960]], uploads={older: after})
                    self.assertEqual(
                        self.dumps(runner), {"complete": True, "failures": failures}
                    )

    def test_upload_times_are_read_in_every_form_the_aws_command_prints(self):
        for text in (
            "2026-10-31T02:00:00+00:00",
            "2026-10-31T02:00:00.000Z",
            "2026-10-30T22:00:00-04:00",
        ):
            with self.subTest(text):
                self.assertEqual(
                    daily_receipts.upload_time(text),
                    datetime(2026, 10, 31, 2, tzinfo=UTC),
                )

    def test_an_unencrypted_file_is_a_failure_even_next_to_encrypted_dumps(self):
        for age in (timedelta(hours=1), timedelta(hours=40)):
            for suffix in (".dump", ".DUMP", ".dump.gz", ".sql", ".dump.age.txt"):
                extra = [[dump_key("eregister", age, suffix), 40960]]
                with self.subTest(suffix, age=age):
                    self.assertEqual(
                        self.dumps(DumpRunner(extra=extra)),
                        {"complete": True, "failures": 1},
                    )
        # The empty object that a storage console makes for a folder is no file.
        for size, failures in ((0, 0), (40960, 1)):
            with self.subTest(folder=size):
                self.assertEqual(
                    self.dumps(DumpRunner(extra=[["production/2026/10/31/", size]])),
                    {"complete": True, "failures": failures},
                )

    def test_a_dump_far_smaller_than_any_real_one_is_a_failure(self):
        for name in DUMP_DATABASES:
            for size, failures in ((0, 1), (9_999, 1), (10_000, 0)):
                with self.subTest(name, size=size):
                    self.assertEqual(
                        self.dumps(DumpRunner(sizes={name: size})),
                        {"complete": True, "failures": failures},
                    )
        # A database that is not on the list may be small.
        extra = [[dump_key("scratch", timedelta(hours=1)), 200]]
        self.assertEqual(
            self.dumps(DumpRunner(extra=extra)), {"complete": True, "failures": 0}
        )
        # Only the newest dump of a database counts.
        for age, failures in ((timedelta(hours=1), 1), (timedelta(hours=12), 0)):
            extra = [[dump_key("eregister", age), 200]]
            with self.subTest(age=age):
                self.assertEqual(
                    self.dumps(DumpRunner(extra=extra)),
                    {"complete": True, "failures": failures},
                )

    def test_a_listing_in_another_form_is_a_gap(self):
        key = dump_key("app_prod", timedelta(hours=1))
        for listing in (
            "not json",
            "5",
            "0",
            "false",
            '""',
            "{}",
            '{"key": 1}',
            json.dumps([key]),
            json.dumps([[key]]),
            json.dumps([[key, 40960]]),
            json.dumps([[key, "40960", received(key)]]),
            json.dumps([[key, True, received(key)]]),
            json.dumps([[None, 40960, received(key)]]),
            json.dumps([[key, 40960, None]]),
            json.dumps([[key, 40960, 5]]),
            json.dumps([[key, 40960, "yesterday"]]),
            json.dumps([[key, 40960, "2026-10-31T02:00:00"]]),
        ):
            with self.subTest(listing):
                self.assertEqual(
                    self.dumps(DumpRunner(listing=listing)),
                    {"complete": False, "reason": "backup marker invalid"},
                )

    def test_a_backup_that_cannot_be_read_never_hides_the_failure_of_another(self):
        unreadable = (
            "not json",
            "[" * 200_000,
            daily_receipts.Unavailable("source command unavailable"),
            UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte"),
            OSError("private"),
        )
        for kinds in ("core,dumps", "dumps,core"):
            for age, complete in ((3, False), (30, True)):
                for listing in unreadable:
                    with self.subTest(kinds, age=age, listing=str(listing)[:40]):
                        marker = core_marker("production", timedelta(hours=age))
                        env = {**ENV, "MONITORING_BACKUP_KINDS": kinds}
                        receipt = daily_receipts.collect(
                            "production",
                            env,
                            DumpRunner(marker=marker, listing=listing),
                            fake_sentry([[], []]),
                            NOW,
                        )
                        result = receipt["sources"]["backups"]
                        self.assertEqual(result["complete"], complete)
                        self.assertEqual(
                            result.get("failures"), 1 if complete else None
                        )
                        self.assertNotIn("private", json.dumps(receipt))
                        # The other sources are still reported.
                        self.assertTrue(receipt["sources"]["worker-jobs"]["complete"])

    def test_unknown_backup_kind_is_a_gap_and_reads_nothing(self):
        # A misspelt kind must never leave the backups unchecked without a word.
        for kinds in ("dump", "Dumps", "dumps,cores", "core,dumps,dumps"):
            with self.subTest(kinds):
                runner = DumpRunner(marker=core_marker("production"))
                env = {**ENV, "MONITORING_BACKUP_KINDS": kinds}
                receipt = daily_receipts.collect(
                    "production", env, runner, fake_sentry([[], []]), NOW
                )
                self.assertEqual(
                    receipt["sources"]["backups"],
                    {
                        "complete": False,
                        "reason": "backup coverage config unavailable",
                    },
                )
                self.assertFalse(any(c["args"][0] == "aws" for c in runner.calls))

    def test_unreadable_dump_listing_is_a_gap_not_a_pass(self):
        self.assertEqual(
            self.dumps(DumpRunner(fail=("aws",))),
            {"complete": False, "reason": "backup marker unavailable"},
        )

    def test_missing_sources_are_incomplete_with_fixed_reasons(self):
        runner = FakeRunner(redis="", fail={"psql", "aws"})
        env = {k: v for k, v in ENV.items() if k != "MONITORING_SENTRY_TOKEN"}
        env["MONITORING_SECRET_EXPIRY_DATES"] = "2026-11-10"
        receipt, _runner, _fetch = self.collect(runner=runner, env=env)
        sources = receipt["sources"]
        self.assertEqual(
            {name: item.get("reason") for name, item in sources.items()},
            {
                "sentry": "Sentry read token unavailable",
                "eregister-sends": "database aggregate unavailable",
                "wis2-sends": "database aggregate unavailable",
                "worker-jobs": "telemetry job coverage incomplete",
                "notification-sweeps": "telemetry job coverage incomplete",
                "secrets": "secret expiry timezone missing",
                "backups": "backup marker unavailable",
            },
        )
        self.assertFalse(any(item["complete"] for item in sources.values()))
        self.assertNotIn("private stderr", json.dumps(receipt))

    def test_a_row_for_every_job_the_worker_counts_leaves_the_receipt_complete(self):
        counted = api_counted_jobs()
        # The worker counts more jobs than the check tracks, and never fewer.
        self.assertLess(daily_receipts.ops.TRACKED_JOBS, counted)
        rows = "".join(
            f"{job}|completed\n5\n{job}|failed\n1\n" for job in sorted(counted)
        )
        receipt, _runner, _fetch = self.collect(runner=FakeRunner(redis=rows))
        self.assertEqual(
            {
                name: receipt["sources"][name]
                for name in ("worker-jobs", "notification-sweeps")
            },
            {
                "worker-jobs": {"complete": True, "failures": len(counted)},
                "notification-sweeps": {"complete": True, "failures": 1},
            },
        )

    def test_a_failing_job_the_check_does_not_track_is_still_counted(self):
        rows = (
            JOBS
            + "send_wis2_publications|completed\n280\nsend_wis2_publications|failed\n7\n"
        )
        receipt, _runner, _fetch = self.collect(runner=FakeRunner(redis=rows))
        self.assertEqual(
            receipt["sources"]["worker-jobs"], {"complete": True, "failures": 2 + 7}
        )
        self.assertEqual(
            receipt["sources"]["notification-sweeps"], {"complete": True, "failures": 0}
        )

    def test_a_malformed_row_is_refused_whatever_job_it_names(self):
        jobs = {f"{job}|completed": 1 for job in daily_receipts.ops.TRACKED_JOBS}
        for row, count, reason in (
            ("expire_cap_alerts|started", 1, "telemetry labels invalid"),
            ("expire_cap_alerts", 1, "telemetry labels invalid"),
            ("expire_cap_alerts|failed", -1, "telemetry counts invalid"),
            ("expire_cap_alerts|failed", True, "telemetry counts invalid"),
            ("expire_cap_alerts|failed", "7", "telemetry counts invalid"),
        ):
            with (
                self.subTest(row=row, count=count),
                self.assertRaisesRegex(daily_receipts.Unavailable, f"^{reason}$"),
            ):
                daily_receipts.ops.job_failures("worker-jobs", {**jobs, row: count})

    def test_an_untracked_job_never_stands_in_for_a_tracked_one(self):
        rows = JOBS.replace("run_notification_sweeps", "expire_cap_alerts")
        receipt, _runner, _fetch = self.collect(runner=FakeRunner(redis=rows))
        for name in ("worker-jobs", "notification-sweeps"):
            self.assertEqual(
                receipt["sources"][name],
                {"complete": False, "reason": "telemetry job coverage incomplete"},
            )

    def test_partial_worker_coverage_and_bad_counter_output_are_incomplete(self):
        for redis in (
            "process_cap_jobs|completed\n1\n",
            "ERR wrong type\n",
            "a|failed\nx\n",
        ):
            receipt, _runner, _fetch = self.collect(runner=FakeRunner(redis=redis))
            self.assertFalse(receipt["sources"]["worker-jobs"]["complete"], redis)

    def test_sentry_address_and_slugs_are_validated(self):
        for override in (
            {"MONITORING_SENTRY_URL": "https://evil.example/"},
            {"MONITORING_SENTRY_URL": "http://sentry.io"},
            {"MONITORING_SENTRY_ORG": "../admin"},
        ):
            fetch = fake_sentry([])
            receipt, _runner, _ = self.collect(fetch=fetch, env={**ENV, **override})
            self.assertFalse(receipt["sources"]["sentry"]["complete"])
            self.assertEqual(fetch.calls, [])

    def test_sentry_host_must_match_the_strict_allow_list(self):
        for url in (
            "https://evil.com\\.sentry.io",
            "https://evil.com%5c.sentry.io",
            "https://sentry.io.evil.com",
            "https://evilsentry.io",
            "https://sentry.io:444",
            "https://sentry.io/api/0/",
            "https://de.sentry.io?x=1",
            "https://de.sentry.io#fragment",
            "https://user:pass@sentry.io",
            "https:// sentry.io",
        ):
            fetch = fake_sentry([])
            receipt, _, _ = self.collect(
                fetch=fetch, env={**ENV, "MONITORING_SENTRY_URL": url}
            )
            self.assertEqual(
                receipt["sources"]["sentry"],
                {"complete": False, "reason": "Sentry API address invalid"},
                url,
            )
            self.assertEqual(fetch.calls, [], url)
        for url, origin in (
            ("https://de.sentry.io", "https://de.sentry.io"),
            ("https://US.Sentry.IO/", "https://us.sentry.io"),
            ("https://sentry.io", "https://sentry.io"),
        ):
            fetch = fake_sentry([[], []])
            receipt, _, _ = self.collect(
                fetch=fetch, env={**ENV, "MONITORING_SENTRY_URL": url}
            )
            self.assertTrue(receipt["sources"]["sentry"]["complete"], url)
            self.assertTrue(
                all(call.startswith(f"{origin}/api/0/") for call, _ in fetch.calls)
            )

    def test_spaces_endpoint_must_be_a_digitalocean_spaces_region_host(self):
        for endpoint in (
            "https://evil.example",
            "https://nyc3.digitaloceanspaces.com.evil.com",
            "https://grenmet-backups.nyc3.digitaloceanspaces.com",
            "https://evil.com\\.digitaloceanspaces.com",
            "https://nyc3.digitaloceanspaces.com:8443",
            "https://nyc3.digitaloceanspaces.com/bucket",
            "https://key@nyc3.digitaloceanspaces.com",
            "http://nyc3.digitaloceanspaces.com",
            "",
        ):
            runner = FakeRunner()
            receipt, _, _ = self.collect(
                runner=runner, env={**ENV, "MONITORING_SPACES_ENDPOINT": endpoint}
            )
            self.assertEqual(
                receipt["sources"]["backups"],
                {"complete": False, "reason": "backup storage config unavailable"},
                endpoint,
            )
            self.assertFalse(any(c["args"][0] == "aws" for c in runner.calls))
        runner = FakeRunner()
        receipt, _, _ = self.collect(
            runner=runner,
            env={
                **ENV,
                "MONITORING_SPACES_ENDPOINT": "https://SFO3.digitaloceanspaces.com/",
            },
        )
        self.assertTrue(receipt["sources"]["backups"]["complete"])
        aws = next(c for c in runner.calls if c["args"][0] == "aws")
        self.assertEqual(
            aws["args"][aws["args"].index("--endpoint-url") + 1],
            "https://sfo3.digitaloceanspaces.com",
        )

    def test_unknown_role_or_backup_kind_is_refused(self):
        receipt, runner, _ = self.collect(
            env={
                **ENV,
                "MONITORING_DB_ROLE": "x; DROP",
                "MONITORING_BACKUP_KINDS": "core,core",
            }
        )
        self.assertFalse(receipt["sources"]["eregister-sends"]["complete"])
        self.assertFalse(receipt["sources"]["backups"]["complete"])
        self.assertFalse(any("psql" in c["args"] for c in runner.calls))

    def test_staging_without_backup_kinds_is_not_applicable(self):
        # Owner decision, 5 December 2026 (#648): staging is throwaway and has
        # no backup bucket, so its half must not block the production result.
        without = {k: v for k, v in ENV.items() if not k.startswith("MONITORING_SPA")}
        for kinds in (None, "", " , "):
            env = {k: v for k, v in without.items() if k != "MONITORING_BACKUP_KINDS"}
            if kinds is not None:
                env["MONITORING_BACKUP_KINDS"] = kinds
            receipt, runner, _ = self.collect(env=env)
            self.assertEqual(
                receipt["sources"]["backups"],
                {
                    "complete": False,
                    "notApplicable": True,
                    "reason": "no backup kinds declared",
                },
                kinds,
            )
            self.assertFalse(any(c["args"][0] == "aws" for c in runner.calls))
        # Declared kinds are still checked in full: a broken setup is a gap.
        receipt, _, _ = self.collect(env={**without, "MONITORING_BACKUP_KINDS": "core"})
        self.assertEqual(
            receipt["sources"]["backups"],
            {"complete": False, "reason": "backup storage config unavailable"},
        )

    def test_production_without_backup_kinds_fails_and_is_never_skipped(self):
        for kinds in (None, "", " , "):
            env = {k: v for k, v in ENV.items() if k != "MONITORING_BACKUP_KINDS"}
            if kinds is not None:
                env["MONITORING_BACKUP_KINDS"] = kinds
            runner = FakeRunner(marker=core_marker("production"))
            receipt = daily_receipts.collect(
                "production", env, runner, fake_sentry([[], []]), NOW
            )
            self.assertEqual(
                receipt["sources"]["backups"],
                {"complete": False, "reason": "backup kinds required in production"},
                kinds,
            )
            self.assertFalse(any(c["args"][0] == "aws" for c in runner.calls))
        # Only the listed throwaway environments may ever skip the check.
        self.assertEqual(daily_receipts.BACKUPS_OPTIONAL, frozenset({"staging"}))

    def recovery(self, environment, answer, kinds="pitr", **env):
        """The backups result with `pitr` declared; `answer` is the health check's."""
        test = self

        class Runner(DumpRunner):
            def __call__(self, args, **kwargs):
                if args[:4] == ["docker", "exec", "-u", "postgres"]:
                    test.assertEqual(args[-2:], ["sh", HEALTH_CHECK])
                    self.calls.append({"args": args, "env": kwargs.get("env") or {}})
                    if isinstance(answer, Exception):
                        raise answer
                    return subprocess.CompletedProcess(args, answer, "s3://private", "")
                return super().__call__(args, **kwargs)

        runner = Runner(**env.pop("runner", {}))
        receipt = daily_receipts.collect(
            environment,
            {**ENV, **env, "MONITORING_BACKUP_KINDS": kinds},
            runner,
            fake_sentry([[], []]),
            NOW,
        )
        self.assertNotIn("private", json.dumps(receipt))
        return receipt["sources"]["backups"], runner

    def test_recovery_health_check_decides_pass_or_failure(self):
        for environment, project in (
            ("staging", "grenmet-staging"),
            ("production", "grenmet"),
        ):
            with self.subTest(environment=environment):
                # Staging has no backup bucket, so nothing may ask for one.
                no_bucket = dict.fromkeys(
                    (name for name in ENV if name.startswith("MONITORING_SPACES")), ""
                )
                result, runner = self.recovery(environment, 0, **no_bucket)
                self.assertEqual(result, {"complete": True, "failures": 0})
                ps = [c["args"] for c in runner.calls if c["args"][1] == "ps"]
                self.assertIn(f"label=com.docker.compose.project={project}", ps[-1])
                self.assertIn("label=com.docker.compose.service=db", ps[-1])
                result, _runner = self.recovery(environment, 1, **no_bucket)
                self.assertEqual(result, {"complete": True, "failures": 1})

    def test_recovery_without_an_answer_is_a_failure_not_a_gap(self):
        # 127: the script is gone, as after a deploy that dropped recovery.
        for answer in (
            2,
            127,
            daily_receipts.Unavailable("source command unavailable"),
            UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte"),
        ):
            with self.subTest(answer=answer):
                result, _runner = self.recovery("staging", answer)
                self.assertEqual(result, {"complete": True, "failures": 1})
        result, _runner = self.recovery("staging", 0, runner={"fail": ("db",)})
        self.assertEqual(result, {"complete": True, "failures": 1})

    def test_recovery_and_dumps_are_counted_together(self):
        for answer, age, failures in ((0, 3, 0), (1, 3, 1), (0, 30, 1), (1, 30, 2)):
            with self.subTest(answer=answer, age=age):
                result, _runner = self.recovery(
                    "production",
                    answer,
                    kinds="dumps,pitr",
                    runner={"age": timedelta(hours=age)},
                )
                self.assertEqual(result, {"complete": True, "failures": failures})

    def test_a_gap_in_the_dumps_does_not_hide_a_recovery_failure(self):
        for answer, expected in (
            (1, {"complete": True, "failures": 1}),
            (0, {"complete": False}),
        ):
            with self.subTest(answer=answer):
                result, _runner = self.recovery(
                    "production",
                    answer,
                    kinds="pitr,dumps",
                    MONITORING_SPACES_BUCKET="",
                )
                self.assertEqual({k: result[k] for k in expected}, expected)

    def test_recovery_is_checked_only_where_it_is_declared(self):
        _result, runner = self.recovery("production", 1, kinds="dumps")
        self.assertFalse([c for c in runner.calls if c["args"][-1] == HEALTH_CHECK])

    def test_summary_and_exit_line_name_a_not_applicable_source(self):
        env = {k: v for k, v in ENV.items() if k != "MONITORING_BACKUP_KINDS"}
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "receipt.json"
            summary = Path(directory) / "summary.md"
            stdout = io.StringIO()
            with (
                unittest.mock.patch.dict("os.environ", env, clear=True),
                contextlib.redirect_stdout(stdout),
            ):
                status = daily_receipts.main(
                    [
                        "--environment",
                        "staging",
                        "--output",
                        str(output),
                        "--summary",
                        str(summary),
                    ],
                    runner=FakeRunner(),
                    fetch=fake_sentry([[], []]),
                )
            self.assertEqual(status, 0)
            self.assertIn(
                "| backups | not applicable |  | no backup kinds declared |",
                summary.read_text(),
            )
            self.assertIn("6/7 sources complete, 1 not applicable.", stdout.getvalue())

    def test_the_collector_has_no_syntax_newer_than_the_droplets_python(self):
        for module in (
            daily_receipts,
            daily_receipts.ops,
            daily_receipts.backup_age,
            daily_receipts.restore_drill,
        ):
            with self.subTest(module.__name__):
                source = Path(module.__file__).read_text(encoding="utf-8")
                ast.parse(source, feature_version=(3, 11))

    def test_main_writes_a_private_receipt_and_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "receipt.json"
            summary = Path(directory) / "summary.md"
            fetch = fake_sentry([[], []])
            with unittest.mock.patch.dict("os.environ", ENV, clear=True):
                status = daily_receipts.main(
                    [
                        "--environment",
                        "staging",
                        "--output",
                        str(output),
                        "--summary",
                        str(summary),
                    ],
                    runner=FakeRunner(),
                    fetch=fetch,
                )
            self.assertEqual(status, 0)
            self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o600)
            self.assertLess(output.stat().st_size, 65_536)
            receipt = json.loads(output.read_text())
            self.assertEqual(
                receipt["sources"]["sentry"], {"complete": True, "failures": 0}
            )
            self.assertIn("| sentry | yes | 0 |", summary.read_text())
            self.assertNotIn(SECRET_TOKEN, summary.read_text())


if __name__ == "__main__":
    unittest.main()
