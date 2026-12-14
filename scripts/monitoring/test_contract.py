"""Tests for the live API contract checker (contract.py, #2927). No network."""

import copy
import json
import unittest
from typing import ClassVar
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import contract
from contract import (
    APP_SIGN_IN_PATH,
    CHECKS,
    CONTRACT,
    REFRESH_PATH,
    SIGN_IN_PATH,
    SIGN_OUT_PATH,
    Reply,
    TransportError,
    declared_types,
    judge,
    probe_results,
    render_subset,
    render_sweep,
    resolve,
    run_subset,
    run_sweep,
    sweep_failures,
    sweep_plan,
    validate,
)
from probe import check_contract, maintenance_window, transition

SPEC = json.loads(CONTRACT.read_text())
CONFIG = json.loads(CHECKS.read_text())
STAGING = "https://api.staging.barrels.gd"
# Fake values only; they must never appear in any output.
EMAIL = "contract-member@example.test"
PASSWORD = "contract-test-password-01"
TOKEN = "contract-test-access-token-01"
APP_TOKEN = "contract-test-events-token-01"
EVENTS_LOGIN = APP_SIGN_IN_PATH.format(app="events")
SECRET = "contract-test-session-secret-0000000000000001"
MEMBER = {"CONTRACT_MEMBER_EMAIL": EMAIL, "CONTRACT_MEMBER_PASSWORD": PASSWORD}


def example(schema, spec=SPEC, depth=0):
    """The smallest value a schema accepts, for building fake replies."""
    schema = resolve(schema, spec)
    if not isinstance(schema, dict) or not schema:
        return None
    if "const" in schema:
        return schema["const"]
    if "enum" in schema:
        return schema["enum"][0]
    if "allOf" in schema:
        merged = {}
        for part in schema["allOf"]:
            value = example(part, spec, depth + 1)
            if isinstance(value, dict):
                merged.update(value)
        return merged
    for keyword in ("anyOf", "oneOf"):
        if keyword in schema:
            options = [resolve(option, spec) for option in schema[keyword]]
            usable = [o for o in options if declared_types(o) != ["null"]]
            return example((usable or options)[0], spec, depth + 1)
    types = [name for name in declared_types(schema) if name != "null"]
    kind = types[0] if types else ("null" if declared_types(schema) else None)
    if kind == "object":
        properties = schema.get("properties", {})
        return {
            name: example(properties.get(name, {}), spec, depth + 1)
            for name in schema.get("required", [])
        }
    if kind == "array":
        return (
            [example(schema["items"], spec, depth + 1)]
            if depth < 4 and schema.get("items")
            else []
        )
    if kind == "string":
        return {
            "date-time": "2026-12-07T10:00:00Z",
            "date": "2026-12-07",
            "uuid": "00000000-0000-4000-8000-000000000001",
        }.get(schema.get("format"), "text")
    return {"integer": 1, "number": 1.5, "boolean": True}.get(kind)


def reply_for(operation, status, *, spec=SPEC, broken=False):
    entry = operation["responses"].get(str(status), {})
    content = entry.get("content") or {}
    media = next(iter(content), "")
    if not media:
        return Reply(status, "", b"", 12)
    if media != "application/json":
        return Reply(status, media, b"binary", 12)
    body = example(content[media].get("schema", {}), spec)
    if broken and isinstance(body, dict) and body:
        body.pop(next(iter(body)))
    return Reply(
        status, "application/json; charset=utf-8", json.dumps(body).encode(), 12
    )


class FakeApi:
    """Answers every GET in the contract with a valid example; can break one."""

    def __init__(
        self,
        spec=SPEC,
        broken=(),
        down=False,
        password=PASSWORD,
        events_login_status=200,
        organiser=False,
    ):
        self.events_login_status, self.organiser = events_login_status, organiser
        self.spec, self.broken, self.down, self.password = (
            spec,
            set(broken),
            down,
            password,
        )
        self.calls = []

    def __call__(self, method, url, headers, data=None):
        self.calls.append((method, url, dict(headers), data))
        if self.down:
            raise TransportError("TimeoutError")
        path = urlsplit(url).path
        if method == "POST" and path == SIGN_IN_PATH:
            operation = self.spec["paths"][SIGN_IN_PATH]["post"]
            if json.loads(data)["password"] != self.password:
                return reply_for(operation, 400, spec=self.spec)
            reply = reply_for(operation, 200, spec=self.spec)
            body = json.loads(reply.body)
            body.update(access_token=TOKEN, session_token=SECRET)
            return Reply(200, "application/json", json.dumps(body).encode(), 40)
        if method == "POST" and path == EVENTS_LOGIN:
            operation = self.spec["paths"][APP_SIGN_IN_PATH]["post"]
            fields = json.loads(data)
            assert set(fields) == {"email", "password"}, fields
            if fields["password"] != self.password or self.events_login_status != 200:
                return reply_for(
                    operation, self.events_login_status or 400, spec=self.spec
                )
            reply = reply_for(operation, 200, spec=self.spec)
            body = json.loads(reply.body)
            body.update(access_token=APP_TOKEN, session_token=SECRET)
            return Reply(200, "application/json", json.dumps(body).encode(), 40)
        if method == "POST" and path == REFRESH_PATH:
            return Reply(
                200, "application/json", json.dumps({"access_token": TOKEN}).encode(), 5
            )
        if method == "POST" and path == SIGN_OUT_PATH:
            return Reply(200, "application/json", b'{"message": "ok"}', 5)
        assert method == "GET", method
        operation = self.spec["paths"][path]["get"]
        bearer = headers.get("Authorization")
        signed_in = bearer in {f"Bearer {TOKEN}", f"Bearer {APP_TOKEN}"}
        app_route = path in CONFIG["sweep"]["appSessions"]["events"]["paths"]
        if signed_in and app_route:
            if bearer == f"Bearer {TOKEN}":
                # ADR-0016: an account token is refused by an Events route.
                return reply_for(operation, 401, spec=self.spec)
            expect = CONFIG["sweep"]["appSessions"]["events"]["paths"][path][0]
            if expect == 403 and not self.organiser:
                return reply_for(operation, 403, spec=self.spec)
        if contract.uses_bearer(operation) and not signed_in:
            status = 401 if "401" in operation["responses"] else 403
            return reply_for(operation, status, spec=self.spec)
        success = min(code for code in operation["responses"] if code[0] in "23")
        return reply_for(
            operation, int(success), spec=self.spec, broken=path in self.broken
        )

    def gets(self):
        return [call for call in self.calls if call[0] == "GET"]


def output_of(*texts):
    return "\n".join(texts)


TOY_SPEC = {
    "components": {
        "schemas": {
            "Item": {
                "type": "object",
                "required": ["id", "when"],
                "properties": {
                    "id": {"type": "string", "format": "uuid"},
                    "when": {"type": "string", "format": "date-time"},
                    "count": {"type": "integer"},
                    "note": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                    "kind": {"type": "string", "enum": ["a", "b"]},
                    "token_type": {"const": "bearer"},
                    "nested": {
                        "anyOf": [
                            {"$ref": "#/components/schemas/Nested"},
                            {"type": "null"},
                        ]
                    },
                },
            },
            "Nested": {
                "type": "object",
                "required": ["name"],
                "properties": {"name": {"type": "string"}},
                "additionalProperties": False,
            },
        }
    }
}
TOY_ITEM = {"$ref": "#/components/schemas/Item"}
GOOD = {
    "id": "00000000-0000-4000-8000-000000000001",
    "when": "2026-12-07T10:00:00Z",
    "count": 2,
    "note": None,
    "kind": "a",
    "token_type": "bearer",
    "nested": {"name": "n"},
}


class ValidatorTests(unittest.TestCase):
    spec, item, good = TOY_SPEC, TOY_ITEM, GOOD

    def problems(self, value, schema=None):
        return validate(value, schema or self.item, self.spec)

    def test_a_valid_value_has_no_problems(self):
        self.assertEqual(self.problems(self.good), [])
        self.assertEqual(
            self.problems([self.good], {"type": "array", "items": self.item}), []
        )

    def test_each_break_is_named_by_path_without_the_value(self):
        cases = {
            "$: missing required field 'id'": {
                k: v for k, v in self.good.items() if k != "id"
            },
            "$.count: expected integer, got string": dict(self.good, count="2"),
            "$.count: expected integer, got boolean": dict(self.good, count=True),
            "$.when: not a valid date-time": dict(self.good, when="2026-12-07"),
            "$.id: not a valid uuid": dict(self.good, id="private-value-77"),
            '$.kind: not one of the allowed values ("a", "b")': dict(
                self.good, kind="z"
            ),
            '$.token_type: expected the fixed value "bearer"': dict(
                self.good, token_type="mac"
            ),
            "$.nested: missing required field 'name'": dict(self.good, nested={}),
            "$.nested: 1 field(s) not in the contract": dict(
                self.good, nested={"name": "n", "x": 1}
            ),
        }
        for expected, value in cases.items():
            with self.subTest(expected):
                found = self.problems(value)
                self.assertIn(expected, found)
                self.assertNotIn("private-value-77", " ".join(found))

    def test_nullable_unions_and_numbers(self):
        self.assertEqual(self.problems(dict(self.good, nested=None)), [])
        self.assertEqual(validate(3, {"type": "number"}, {}), [])
        self.assertEqual(validate(None, {"type": "string", "nullable": True}, {}), [])
        self.assertEqual(
            validate(1, {"anyOf": [{"type": "string"}, {"type": "boolean"}]}, {}),
            ["$: integer matches none of the 2 allowed shapes"],
        )

    def test_array_items_are_checked_and_capped(self):
        found = validate(
            ["a"] * 50, {"type": "array", "items": {"type": "integer"}}, {}
        )
        self.assertEqual(found[0], "$[0]: expected integer, got string")
        self.assertEqual(len(found), contract.MAX_PROBLEMS)

    def test_every_documented_json_reply_in_the_real_contract_validates(self):
        """The validator understands every construct FastAPI emits today."""
        for path, item in SPEC["paths"].items():
            operation = item.get("get")
            if not operation:
                continue
            for status, entry in operation["responses"].items():
                schema = (
                    (entry.get("content") or {})
                    .get("application/json", {})
                    .get("schema")
                )
                if not schema:
                    continue
                with self.subTest(path=path, status=status):
                    self.assertEqual(validate(example(schema), schema, SPEC), [])


ME = SPEC["paths"]["/api/v1/auth/users/me"]["get"]


class JudgeTests(unittest.TestCase):
    operation = ME

    def test_status_and_content_type_must_be_in_the_contract(self):
        self.assertEqual(
            judge(SPEC, self.operation, reply_for(self.operation, 200), signed_in=True),
            ([], []),
        )
        self.assertEqual(
            judge(
                SPEC, self.operation, Reply(500, "text/plain", b"x", 1), signed_in=True
            )[0],
            ["status 500 is not in the contract"],
        )
        self.assertEqual(
            judge(
                SPEC, self.operation, Reply(200, "text/html", b"<p>", 1), signed_in=True
            )[0],
            ["content type text/html is not in the contract"],
        )
        self.assertEqual(
            judge(
                SPEC,
                self.operation,
                Reply(200, "application/json", b"{", 1),
                signed_in=True,
            )[0],
            ["body is not JSON"],
        )

    def test_a_signed_in_401_fails_and_expected_statuses_apply(self):
        refused = reply_for(self.operation, 401)
        self.assertEqual(
            judge(SPEC, self.operation, refused, signed_in=False), ([], [])
        )
        self.assertIn(
            "the signed-in request was refused (401)",
            judge(SPEC, self.operation, refused, signed_in=True)[0],
        )
        self.assertIn(
            "status 403, expected 200",
            judge(
                SPEC,
                self.operation,
                reply_for(self.operation, 403),
                signed_in=True,
                expect=[200],
            )[0],
        )

    def test_an_unlisted_auth_refusal_is_a_gap_not_a_failure(self):
        operation = {
            "security": [{"OAuth2PasswordBearer": []}],
            "responses": {"200": {}},
        }
        body = Reply(403, "application/json", b'{"detail": "no"}', 1)
        self.assertEqual(
            judge(SPEC, operation, body, signed_in=True),
            ([], ["status 403 is not listed in the contract"]),
        )
        public = {"responses": {"200": {}}}
        self.assertEqual(
            judge(SPEC, public, body, signed_in=True)[0],
            ["status 403 is not in the contract"],
        )


class PlanTests(unittest.TestCase):
    def test_the_sweep_calls_every_get_it_can_without_guessing(self):
        planned, left_out, refused = sweep_plan(SPEC, CONFIG)
        gets = [p for p, item in SPEC["paths"].items() if "get" in item]
        self.assertEqual(refused, [])
        self.assertEqual(len(planned) + len(left_out), len(gets))
        self.assertGreater(len(planned), 150)
        for check in planned:
            operation = SPEC["paths"][check["path"]]["get"]
            supplied = {"path": check["pathParams"], "query": check["query"]}
            for parameter in operation.get("parameters", []):
                if parameter.get("required") and parameter["in"] in supplied:
                    with self.subTest(check["path"], parameter=parameter["name"]):
                        # Every required value is fixed in params and fits its schema.
                        self.assertIn(parameter["name"], supplied[parameter["in"]])
                        self.assertEqual(
                            validate(
                                supplied[parameter["in"]][parameter["name"]],
                                parameter["schema"],
                                SPEC,
                            ),
                            [],
                        )
        reasons = {item["path"]: item["reason"] for item in left_out}
        self.assertTrue(
            reasons["/api/v1/monitoring/admin/freshness/probe"].startswith(
                "takes its own"
            )
        )
        self.assertTrue(any(reason.startswith("needs ") for reason in reasons.values()))
        self.assertIn("/api/v1/auth/users/me", [check["path"] for check in planned])

    def test_the_fixed_params_are_reviewed_read_only_query_values(self):
        for path, values in CONFIG["sweep"]["params"].items():
            with self.subTest(path):
                self.assertIn(path, CONFIG["sweep"]["approved"])
                # No path value: a real record id is never guessed or kept here.
                self.assertEqual(set(values), {"query"})
                self.assertNotIn("{", path)
                self.assertTrue(values["query"])

    def test_supplied_parameters_bring_a_route_into_the_sweep(self):
        path = next(
            p
            for p, item in SPEC["paths"].items()
            if "get" in item
            and [
                x["in"] for x in item["get"].get("parameters", []) if x.get("required")
            ]
            == ["path"]
        )
        name = next(
            x["name"]
            for x in SPEC["paths"][path]["get"]["parameters"]
            if x.get("required")
        )
        config = copy.deepcopy(CONFIG)
        config["sweep"]["params"] = {path: {"path": {name: "a/b@evil.example"}}}
        planned, _, _ = sweep_plan(SPEC, config)
        self.assertNotIn(path, [check["path"] for check in planned], "not reviewed")
        config["sweep"]["approved"].append(path)
        planned, _, _ = sweep_plan(SPEC, config)
        check = next(check for check in planned if check["path"] == path)
        url = contract.build_url(STAGING, check)
        self.assertTrue(
            url.endswith(path.replace("{" + name + "}", "a%2Fb%40evil.example"))
        )
        self.assertEqual(urlsplit(url).hostname, "api.staging.barrels.gd")

    def test_the_subset_and_its_targets_match_the_real_contract(self):
        self.assertIn("post", SPEC["paths"][SIGN_IN_PATH])
        self.assertIn("post", SPEC["paths"][SIGN_OUT_PATH])
        self.assertIn("post", SPEC["paths"][REFRESH_PATH])
        checks = CONFIG["subset"]["checks"]
        self.assertLessEqual(len(checks), 10, "the production set stays small")
        self.assertEqual(len({c["id"] for c in checks}), len(checks))
        for check in checks:
            operation = SPEC["paths"][check["path"]]["get"]
            self.assertIn("200", operation["responses"], check["path"])
            required = [p for p in operation.get("parameters", []) if p.get("required")]
            self.assertEqual(required, [], check["path"])
        for check_id in ["sign-in", *(c["id"] for c in checks)]:
            target = CONFIG["targets"][check_id]
            self.assertTrue(0.9 < target["availability"] < 1, check_id)
            self.assertGreater(target["latencyMs"], 0, check_id)
        self.assertEqual(set(CONFIG["roles"]), {"member", "staff", "admin"})


class ReviewedListTests(unittest.TestCase):
    """Security review of #2935: the sweep only calls paths a person reviewed."""

    sweep = CONFIG["sweep"]

    def test_every_parameterless_get_is_reviewed_or_skipped(self):
        """A new GET fails here until it is added to sweep.approved or sweep.skip."""
        _, left_out, refused = sweep_plan(SPEC, CONFIG)
        self.assertEqual(refused, [])
        unreviewed = sorted(
            item["path"]
            for item in left_out
            if item["reason"].startswith("not reviewed")
        )
        self.assertEqual(
            unreviewed,
            [],
            "check each for side effects and heavy work, then add it to "
            "sweep.approved or sweep.skip in contract-checks.json",
        )

    def test_the_approved_list_has_no_stale_skipped_or_download_entries(self):
        approved = self.sweep["approved"]
        planned = {check["path"] for check in sweep_plan(SPEC, CONFIG)[0]}
        self.assertEqual(len(approved), len(set(approved)))
        self.assertEqual(sorted(approved), approved)
        self.assertEqual(set(approved) & {s["path"] for s in self.sweep["skip"]}, set())
        downloads = {"text/csv", "application/pdf", "application/octet-stream"}
        for path in approved:
            with self.subTest(path):
                self.assertIn(path, planned, "stale entry")
                self.assertIsNone(contract.path_problem(path))
                self.assertNotIn("export", path)
                types = {
                    media
                    for entry in SPEC["paths"][path]["get"]["responses"].values()
                    for media in (entry.get("content") or {})
                }
                self.assertFalse(
                    types & downloads or any(t.startswith("image/") for t in types)
                )
        for path in (
            "/api/v1/cap/statistics/export.csv",
            "/api/v1/profile-images/me/image",
            "/api/v1/payments/org/connect",
        ):
            self.assertNotIn(path, approved)

    def test_the_admin_role_only_calls_its_allowlist(self):
        scope = self.sweep["roleScope"]["admin"]
        self.assertTrue(set(scope) <= set(self.sweep["approved"]))
        self.assertLessEqual(len(scope), 20)
        self.assertFalse([p for p in scope if "audit" in p or "people" in p])
        api = FakeApi()
        environ = dict(
            MEMBER,
            CONTRACT_ADMIN_EMAIL="contract-admin@example.test",
            CONTRACT_ADMIN_PASSWORD=PASSWORD,
        )
        report = run_sweep(SPEC, CONFIG, STAGING, api, environ, sleep=lambda _: None)
        roles = {entry["role"]: entry for entry in report["roles"]}
        self.assertEqual(
            sorted(r["path"] for r in roles["admin"]["results"]), sorted(scope)
        )
        self.assertEqual(len(roles["member"]["results"]), report["planned"] + 1)


HOSTILE_PATHS = (
    "@evil.example/x",
    ".evil.example/x",
    "/api/../x",
    "/api/x?y",
    "/api/x\\@evil.example",
    "/api/x#y",
    "/api/x y",
    "/api/x\nHost: evil.example",
    "//evil.example/api/x",
)


class HostilePathTests(unittest.TestCase):
    """Security review of #2935: a crafted contract path never carries the token away."""

    def hostile_spec(self, path):
        spec = copy.deepcopy(SPEC)
        spec["paths"][path] = {"get": copy.deepcopy(ME)}
        return spec

    def test_the_sweep_refuses_and_reports_hostile_paths_without_a_request(self):
        for path in HOSTILE_PATHS:
            with self.subTest(path=path):
                spec = self.hostile_spec(path)
                config = copy.deepcopy(CONFIG)
                config["sweep"]["approved"].append(path)
                config["sweep"]["roleScope"] = {}
                api = FakeApi(spec=spec)
                report = run_sweep(
                    spec, config, STAGING, api, MEMBER, sleep=lambda _: None
                )
                for _, url, _, _ in api.calls:
                    self.assertTrue(url.startswith(STAGING + "/api/"), url)
                    self.assertNotIn("evil", url)
                self.assertNotIn(path, [urlsplit(c[1]).path for c in api.gets()])
                failures = sweep_failures(report)
                self.assertIn(
                    ("contract", f"GET {path}"), [(r, n) for r, n, _ in failures]
                )
                self.assertIn("FAILED", render_sweep(report, environment="staging"))

    def test_a_single_call_with_a_hostile_path_never_reaches_the_transport(self):
        def transport(*_args, **_kwargs):
            raise AssertionError("no request may be made")

        for path in HOSTILE_PATHS:
            with self.subTest(path=path):
                result = contract.call(
                    self.hostile_spec(path),
                    STAGING,
                    {"id": "x", "path": path},
                    transport,
                    token=TOKEN,
                    organisation="org-test-01",
                )
                self.assertFalse(result["ok"])
                self.assertTrue(result["problems"][0].startswith("path refused"))

    def test_the_subset_refuses_hostile_paths_too(self):
        for path in HOSTILE_PATHS:
            with self.subTest(path=path):
                config = copy.deepcopy(CONFIG)
                config["subset"]["checks"] = [{"id": "x", "path": path}]
                api = FakeApi(spec=self.hostile_spec(path))
                results = run_subset(
                    self.hostile_spec(path), config, STAGING, api, MEMBER
                )
                self.assertFalse(results[1]["ok"])
                self.assertEqual(api.gets(), [])

    def test_the_built_url_must_stay_on_the_origin(self):
        with self.assertRaises(ValueError):
            contract.build_url(STAGING, {"path": "@evil.example/x"})
        url = contract.build_url(
            STAGING, {"path": "/api/v1/{x}", "pathParams": {"x": "../@evil.example"}}
        )
        self.assertEqual(urlsplit(url).hostname, "api.staging.barrels.gd")
        self.assertTrue(urlsplit(url).path.startswith("/api/v1/"))

    def test_summary_text_from_the_contract_cannot_inject_markup_or_mentions(self):
        hostile = "`<img src=x onerror=alert(1)>` @maintainer | **bold**\n# heading"
        report = {
            "roles": [
                {
                    "role": "anonymous",
                    "configured": True,
                    "signIn": None,
                    "results": [
                        {
                            "id": "x",
                            "path": "/api/x",
                            "ok": False,
                            "status": 200,
                            "latencyMs": 1,
                            "problems": [hostile],
                            "gaps": [hostile],
                            "network": False,
                        }
                    ],
                }
            ],
            "leftOut": [{"path": "/api/y", "reason": hostile}],
            "refused": [{"path": hostile, "reason": "path refused"}],
            "planned": 1,
        }
        text = output_of(
            render_sweep(report, environment="staging", contract_sha="`@x`" + "a" * 40),
            render_subset(report["roles"][0]["results"], environment="staging"),
        )
        self.assertNotIn("@maintainer", text)
        self.assertNotIn("@x", text)
        self.assertIn("@\u200bmaintainer", text)
        self.assertNotIn("\n# heading", text)
        for line in text.splitlines():
            if "img" in line:
                # Every hostile fragment sits inside one code span on its line.
                self.assertNotIn("`<img", line)
                self.assertIn("'<img src=x onerror=alert(1)>'", line)
        self.assertEqual(contract.cell(""), "")
        self.assertEqual(contract.cell("a|b"), "`a\\|b`")


class SweepTests(unittest.TestCase):
    def run_sweep(self, api, environ):
        return run_sweep(SPEC, CONFIG, STAGING, api, environ, sleep=lambda _: None)

    def test_a_clean_api_passes_anonymously_and_signed_in(self):
        api = FakeApi()
        report = self.run_sweep(api, MEMBER)
        self.assertEqual(sweep_failures(report), [])
        roles = {entry["role"]: entry for entry in report["roles"]}
        # One more than planned: the account-token refusal check for Events.
        self.assertEqual(len(roles["member"]["results"]), report["planned"] + 1)
        self.assertFalse(roles["staff"]["configured"])
        summary = render_sweep(report, environment="staging", contract_sha="a" * 40)
        self.assertIn("## Live API contract (staging): passed", summary)
        self.assertIn("| `staff` | not configured | 0 | 0 | |", summary)
        # The session is revoked after the run.
        self.assertEqual(api.calls[-1][1], STAGING + SIGN_OUT_PATH)
        self.assertEqual(json.loads(api.calls[-1][3]), {"session_token": SECRET})

    def test_a_broken_shape_turns_the_run_red_with_the_endpoint_named(self):
        """Acceptance (#2927): one endpoint drops a required field."""
        api = FakeApi(broken={"/api/v1/auth/users/me"})
        report = self.run_sweep(api, MEMBER)
        failures = sweep_failures(report)
        self.assertEqual(
            [(role, name) for role, name, _ in failures],
            [("member", "GET /api/v1/auth/users/me")],
        )
        self.assertIn("missing required field", failures[0][2][0])
        summary = render_sweep(report, environment="staging")
        self.assertIn("## Live API contract (staging): FAILED", summary)
        self.assertIn(
            "| `member` | `GET /api/v1/auth/users/me` | `$: missing required field",
            summary,
        )
        with (
            patch.dict("os.environ", MEMBER, clear=False),
            patch.object(contract, "urllib_transport", api),
            patch("builtins.print"),
            patch("time.sleep"),
        ):
            self.assertEqual(contract.main(["--environment", "staging"]), 1)

    def test_nothing_secret_reaches_the_output(self):
        api = FakeApi(broken={"/api/v1/auth/users/me"})
        report = self.run_sweep(api, MEMBER)
        text = output_of(
            render_sweep(report, environment="staging"), json.dumps(report)
        )
        for secret in (EMAIL, PASSWORD, TOKEN, SECRET):
            self.assertNotIn(secret, text)

    def test_credentials_only_go_to_the_api_with_the_test_user_agent(self):
        api = FakeApi()
        self.run_sweep(api, MEMBER)
        for method, url, headers, _ in api.calls:
            self.assertTrue(url.startswith(STAGING + "/"), url)
            self.assertEqual(headers["User-Agent"], "Barrels-Contract-Check/1")
        posts = [c for c in api.calls if c[0] == "POST" and c[1].endswith(SIGN_IN_PATH)]
        self.assertEqual(json.loads(posts[0][3])["client_type"], "contract-check")

    def test_only_allowlisted_origins_are_ever_contacted(self):
        for origin in (
            "https://api.barrels.gd.example.com",
            "http://api.barrels.gd",
            "https://api.barrels.gd:8443",
            "https://user@api.barrels.gd",
            "https://example.com",
        ):
            api = FakeApi()
            with self.subTest(origin), self.assertRaises(ValueError):
                run_sweep(SPEC, CONFIG, origin, api, MEMBER)
            self.assertEqual(api.calls, [])

    def test_a_wrong_password_fails_the_role_and_skips_its_requests(self):
        api = FakeApi(password="another-test-password-02")
        report = self.run_sweep(api, MEMBER)
        failures = sweep_failures(report)
        self.assertEqual(failures[0][:2], ("member", f"POST {SIGN_IN_PATH}"))
        self.assertIn("status 400, expected 200", failures[0][2])
        self.assertFalse(any(c[2].get("Authorization") for c in api.gets()))

    def events_results(self, report, role="member"):
        entry = next(e for e in report["roles"] if e["role"] == role)
        found = {}
        for r in entry["results"]:
            if r["path"] in CONFIG["sweep"]["appSessions"]["events"][
                "paths"
            ] and not r.get("accountToken"):
                found[r["path"]] = r
        return found

    def test_events_routes_are_checked_with_an_events_app_session(self):
        api = FakeApi()
        report = self.run_sweep(api, MEMBER)
        self.assertEqual(sweep_failures(report), [])
        paths = CONFIG["sweep"]["appSessions"]["events"]["paths"]
        member = self.events_results(report)
        self.assertEqual(set(member), set(paths))
        for path, expect in paths.items():
            self.assertEqual(member[path]["status"], expect[0], path)
        # Each path is called with the app token, never the account token.
        for _method, url, headers, _data in api.gets():
            refusal = (
                urlsplit(url).path
                == CONFIG["sweep"]["appSessions"]["events"]["accountTokenRefused"]
            )
            if (
                urlsplit(url).path in paths
                and headers.get("Authorization")
                and not (refusal and headers["Authorization"] == f"Bearer {TOKEN}")
            ):
                self.assertEqual(headers["Authorization"], f"Bearer {APP_TOKEN}")
        # Sign-in is read-only and sends only the email and password.
        login = [c for c in api.calls if c[1].endswith(EVENTS_LOGIN)]
        self.assertEqual(len(login), 1)
        self.assertEqual(
            json.loads(login[0][3]), {"email": EMAIL, "password": PASSWORD}
        )
        # Anonymous is judged as before and both sessions are revoked.
        anonymous = self.events_results(report, "anonymous")
        self.assertEqual(set(anonymous), set(paths))
        logouts = [c for c in api.calls if c[1].endswith(SIGN_OUT_PATH)]
        self.assertEqual(len(logouts), 2)

    def test_a_member_who_became_an_organiser_fails_the_403_checks(self):
        report = self.run_sweep(FakeApi(organiser=True), MEMBER)
        failed = {name for role, name, _ in sweep_failures(report) if role == "member"}
        forbidden = {
            f"GET {p}"
            for p, expect in CONFIG["sweep"]["appSessions"]["events"]["paths"].items()
            if expect == [403]
        }
        self.assertEqual(failed, forbidden)

    def test_a_failed_events_sign_in_is_named_and_skips_those_routes_only(self):
        report = self.run_sweep(FakeApi(events_login_status=403), MEMBER)
        failures = [f for f in sweep_failures(report) if f[0] == "member"]
        self.assertEqual([f[1] for f in failures], [f"POST {EVENTS_LOGIN}"])
        self.assertEqual(self.events_results(report), {})
        self.assertNotIn(MEMBER["CONTRACT_MEMBER_PASSWORD"], repr(failures))

    def test_a_role_not_listed_never_calls_events_routes_with_its_account_token(self):
        paths = CONFIG["sweep"]["appSessions"]["events"]["paths"]
        config = copy.deepcopy(CONFIG)
        config["sweep"]["appSessions"]["events"]["roles"] = []
        api = FakeApi()
        report = run_sweep(SPEC, config, STAGING, api, MEMBER, sleep=lambda _: None)
        self.assertEqual(sweep_failures(report), [])
        self.assertEqual(self.events_results(report), {})
        self.assertFalse(any(c[1].endswith(EVENTS_LOGIN) for c in api.calls))
        for _method, url, headers, _data in api.gets():
            if urlsplit(url).path in paths:
                self.assertFalse(headers.get("Authorization"))

    def test_a_crashing_app_sign_in_still_revokes_the_account_session(self):
        api = FakeApi()
        real = contract.sign_in

        def crashing(spec, origin, creds, transport, app=""):
            if app:
                raise KeyError(app)
            return real(spec, origin, creds, transport)

        with (
            patch.object(contract, "sign_in", crashing),
            self.assertRaises(KeyError),
        ):
            self.run_sweep(api, MEMBER)
        logouts = [c for c in api.calls if c[1].endswith(SIGN_OUT_PATH)]
        self.assertEqual(len(logouts), 1)
        self.assertEqual(json.loads(logouts[0][3]), {"session_token": SECRET})

    def test_the_account_token_must_still_be_refused_by_events(self):
        api = FakeApi()
        report = self.run_sweep(api, MEMBER)
        path = CONFIG["sweep"]["appSessions"]["events"]["accountTokenRefused"]
        member = next(e for e in report["roles"] if e["role"] == "member")
        refused = [r for r in member["results"] if r["path"] == path]
        self.assertEqual([r["status"] for r in refused], [200, 401])
        self.assertEqual([r["accountToken"] for r in refused], [False, True])
        self.assertEqual(sweep_failures(report), [])
        account_calls = [
            c
            for c in api.gets()
            if urlsplit(c[1]).path == path
            and c[2].get("Authorization") == f"Bearer {TOKEN}"
        ]
        self.assertEqual(len(account_calls), 1)

    def test_events_accepting_an_account_token_fails_the_run(self):
        class Open(FakeApi):
            def __call__(self, method, url, headers, data=None):
                if (
                    method == "GET"
                    and headers.get("Authorization") == f"Bearer {TOKEN}"
                    and urlsplit(url).path.startswith("/api/v1/events/me/tickets")
                ):
                    operation = self.spec["paths"][urlsplit(url).path]["get"]
                    return reply_for(operation, 200, spec=self.spec)
                return super().__call__(method, url, headers, data)

        failed = sweep_failures(self.run_sweep(Open(), MEMBER))
        self.assertEqual(len(failed), 1)
        self.assertIn("expected 401", failed[0][2][0])

    def test_an_unreachable_api_stops_after_three_requests(self):
        api = FakeApi(down=True)
        report = self.run_sweep(api, {})
        self.assertEqual(len(api.calls), 3)
        self.assertIn(
            ("anonymous", "the API"), [(r, n) for r, n, _ in sweep_failures(report)]
        )

    def long_sweep(self, api):
        ticks = iter(range(0, 10_000_000, 100))
        return run_sweep(
            SPEC,
            CONFIG,
            STAGING,
            api,
            MEMBER,
            sleep=lambda _: None,
            clock=lambda: next(ticks),
        )

    def test_a_long_sweep_renews_an_app_token_through_its_session(self):
        api = FakeApi()
        self.long_sweep(api)
        renewals = [c for c in api.calls if c[1].endswith(REFRESH_PATH)]
        self.assertGreater(len(renewals), 1)
        self.assertEqual(json.loads(renewals[0][3]), {"session_token": SECRET})

    def test_a_long_sweep_signs_the_account_in_again_before_ten_minutes(self):
        """Staff routes need an account sign-in under 10 minutes old (#3842), and a
        refresh keeps the old sign-in time, so the account signs in again."""
        api = FakeApi()
        report = self.long_sweep(api)
        member = next(r for r in report["roles"] if r["role"] == "member")
        self.assertNotIn("stopped", member)
        account_sign_ins = [c for c in api.calls if c[1].endswith(SIGN_IN_PATH)]
        self.assertGreater(len(account_sign_ins), 2)
        self.assertLess(contract.SIGN_IN_AGAIN_SECONDS, 600)
        # Every replaced session is signed out: one sign-out per sign-in at least.
        sign_outs = [c for c in api.calls if c[1].endswith(SIGN_OUT_PATH)]
        self.assertGreaterEqual(len(sign_outs), len(account_sign_ins))

    def test_a_429_is_retried_once_after_retry_after(self):
        operation = SPEC["paths"]["/api/v1/auth/users/me"]["get"]
        answers = [
            Reply(429, "application/json", b"{}", 1, retry_after="2"),
            reply_for(operation, 200),
        ]
        waits = []
        result = contract.call(
            SPEC,
            STAGING,
            {"id": "me", "path": "/api/v1/auth/users/me"},
            lambda *a, **k: answers.pop(0),
            token=TOKEN,
            sleep=waits.append,
        )
        self.assertTrue(result["ok"])
        self.assertEqual(waits, [2.0])


class RequiredRolesTests(unittest.TestCase):
    REPORT: ClassVar = {
        "roles": [
            {"role": "anonymous", "configured": True},
            {"role": "member", "configured": True},
            {"role": "staff", "configured": False},
        ]
    }

    def test_an_unset_required_role_is_reported(self):
        self.assertEqual(
            contract.unconfigured_required(self.REPORT, ["member", "staff"]),
            ["staff"],
        )

    def test_no_required_roles_means_nothing_to_report(self):
        self.assertEqual(contract.unconfigured_required(self.REPORT, []), [])

    def test_main_fails_a_clean_sweep_when_a_required_role_is_unset(self):
        report = {**self.REPORT, "leftOut": [], "planned": 0}
        with (
            patch.object(contract, "run_sweep", return_value=report),
            patch.object(contract, "sweep_failures", return_value=[]),
            patch.object(contract, "render_sweep", return_value="summary"),
        ):
            self.assertEqual(contract.main(["--environment", "staging"]), 0)
            self.assertEqual(
                contract.main(
                    ["--environment", "staging", "--require-roles", "member,staff"]
                ),
                1,
            )


class ProductionSweepTests(unittest.TestCase):
    """Production gets a short read-only sweep as the member account only (#2927)."""

    PRODUCTION = "https://api.barrels.gd"
    ENVIRON: ClassVar = {
        **MEMBER,
        "CONTRACT_STAFF_EMAIL": "contract-staff@example.test",
        "CONTRACT_STAFF_PASSWORD": "contract-test-password-02",
        "CONTRACT_ADMIN_EMAIL": "contract-admin@example.test",
        "CONTRACT_ADMIN_PASSWORD": "contract-test-password-03",
    }

    def run_production(self, api, environ=None):
        return run_sweep(
            SPEC,
            CONFIG,
            self.PRODUCTION,
            api,
            self.ENVIRON if environ is None else environ,
            sleep=lambda _: None,
            scope=contract.production_scope(CONFIG),
        )

    def test_the_list_is_reviewed_plain_and_free_of_app_routes(self):
        scope = contract.production_scope(CONFIG)
        approved = set(CONFIG["sweep"]["approved"])
        planned = {c["path"] for c in sweep_plan(SPEC, CONFIG)[0]}
        app_routes = contract.app_session_routes(CONFIG)
        for path in scope["paths"]:
            self.assertIn(path, approved)
            self.assertIn(path, planned, f"{path} would not be called")
            self.assertNotIn(path, app_routes)
            self.assertNotIn("/admin", path)
            self.assertNotIn("export", path)
        self.assertEqual(scope["roles"], ["member"])

    def test_only_listed_paths_are_called_and_only_by_the_member(self):
        api = FakeApi()
        report = self.run_production(api)
        self.assertEqual(sweep_failures(report), [])
        listed = set(CONFIG["sweep"]["production"]["paths"])
        self.assertEqual(report["planned"], len(listed))
        self.assertEqual({urlsplit(c[1]).path for c in api.gets()}, listed)
        self.assertTrue(all(c[1].startswith(self.PRODUCTION) for c in api.calls))
        self.assertEqual({c[0] for c in api.calls}, {"GET", "POST"})
        posts = {urlsplit(c[1]).path for c in api.calls if c[0] == "POST"}
        self.assertEqual(posts, {SIGN_IN_PATH, SIGN_OUT_PATH})
        roles = {e["role"]: e for e in report["roles"]}
        self.assertEqual(set(roles), {"anonymous", "member"})
        self.assertEqual(len(roles["member"]["results"]), len(listed))
        self.assertTrue(
            any(i["reason"] == "not on the production list" for i in report["leftOut"])
        )

    def test_a_broken_shape_names_the_endpoint(self):
        api = FakeApi(broken={"/api/v1/auth/users/me"})
        report = self.run_production(api)
        self.assertEqual(
            [(role, name) for role, name, _ in sweep_failures(report)],
            [("member", "GET /api/v1/auth/users/me")],
        )

    def test_no_secret_reaches_the_summary(self):
        report = self.run_production(FakeApi())
        summary = render_sweep(report, environment="production")
        self.assertIn("## Live API contract (production): passed", summary)
        for secret in (EMAIL, PASSWORD, TOKEN, SECRET):
            self.assertNotIn(secret, summary)

    def test_any_role_but_member_is_refused_at_runtime(self):
        for roles in (["member", "staff"], ["admin"], [], ["staff"]):
            config = copy.deepcopy(CONFIG)
            config["sweep"]["production"]["roles"] = roles
            with self.assertRaises(ValueError):
                contract.production_scope(config)

    def test_staff_and_admin_accounts_in_the_environment_are_never_used(self):
        api = FakeApi()
        report = self.run_production(api)
        self.assertEqual({e["role"] for e in report["roles"]}, {"anonymous", "member"})
        sent = {
            json.loads(c[3])["email"]
            for c in api.calls
            if c[0] == "POST" and c[3] and "email" in json.loads(c[3])
        }
        self.assertEqual(sent, {EMAIL})

    def test_a_listed_path_missing_from_the_contract_is_warned_about(self):
        spec = copy.deepcopy(SPEC)
        del spec["paths"]["/api/v1/push/vapid-public-key"]
        report = run_sweep(
            spec,
            CONFIG,
            self.PRODUCTION,
            FakeApi(spec=spec),
            self.ENVIRON,
            sleep=lambda _: None,
            scope=contract.production_scope(CONFIG),
        )
        self.assertEqual(
            report["warnings"],
            [
                "/api/v1/push/vapid-public-key is on the production list but not in the contract"
            ],
        )
        summary = render_sweep(report, environment="production")
        self.assertIn("Warning (not failing)", summary)
        self.assertIn("vapid-public-key", summary)
        self.assertIn("passed", summary)
        self.assertEqual(self.run_production(FakeApi())["warnings"], [])

    def test_an_empty_list_is_refused(self):
        config = copy.deepcopy(CONFIG)
        config["sweep"]["production"]["paths"] = []
        with self.assertRaises(ValueError):
            contract.production_scope(config)
        del config["sweep"]["production"]
        with self.assertRaises(ValueError):
            contract.production_scope(config)

    def test_main_scopes_production_and_requires_the_member(self):
        report = {
            "roles": [
                {"role": "anonymous", "configured": True},
                {"role": "member", "configured": False},
            ],
            "leftOut": [],
            "planned": 0,
        }
        with (
            patch.object(contract, "run_sweep", return_value=report) as sweep,
            patch.object(contract, "sweep_failures", return_value=[]),
            patch.object(contract, "render_sweep", return_value="summary"),
        ):
            code = contract.main(
                ["--environment", "production", "--require-roles", "member"]
            )
            self.assertEqual(code, 1)
            self.assertEqual(
                sweep.call_args.kwargs["scope"],
                contract.production_scope(CONFIG),
            )
            contract.main(["--environment", "staging"])
            self.assertIsNone(sweep.call_args.kwargs["scope"])


class SignOutAlwaysTests(unittest.TestCase):
    """A 200 sign-in is revoked even when the contract cannot judge it (#2927)."""

    @staticmethod
    def transport(calls, body):
        def send(method, url, headers, data=None):
            calls.append((method, urlsplit(url).path, data))
            if urlsplit(url).path == SIGN_IN_PATH:
                return Reply(200, "application/json", json.dumps(body).encode(), 5)
            return Reply(204, "", b"", 5)

        return send

    def signed_out(self, calls):
        return [
            json.loads(data)
            for method, path, data in calls
            if method == "POST" and path == SIGN_OUT_PATH
        ]

    def test_a_sign_in_that_breaks_the_contract_is_signed_out(self):
        calls = []
        # Wrong shape: no access_token, but a session token is present.
        send = self.transport(calls, {"session_token": SECRET})
        report = run_sweep(SPEC, CONFIG, STAGING, send, MEMBER, sleep=lambda _: None)
        member = next(e for e in report["roles"] if e["role"] == "member")
        self.assertTrue(member["signIn"])
        self.assertEqual(self.signed_out(calls), [{"session_token": SECRET}])

    def test_a_200_without_access_token_under_a_lax_contract_is_signed_out(self):
        calls = []
        spec = copy.deepcopy(SPEC)
        schema = spec["paths"][SIGN_IN_PATH]["post"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]
        schema.pop("$ref", None)
        schema.clear()
        send = self.transport(calls, {"session_token": SECRET})
        session = contract.sign_in(
            spec, STAGING, contract.account("member", MEMBER), send
        )
        self.assertTrue(session.problems)
        self.assertEqual(session.secret, SECRET)
        report = run_sweep(spec, CONFIG, STAGING, send, MEMBER, sleep=lambda _: None)
        self.assertTrue(
            next(e for e in report["roles"] if e["role"] == "member")["signIn"]
        )
        self.assertEqual(self.signed_out(calls)[-1], {"session_token": SECRET})

    def test_a_contract_without_the_sign_in_path_still_signs_out(self):
        calls = []
        spec = copy.deepcopy(SPEC)
        del spec["paths"][SIGN_IN_PATH]
        send = self.transport(calls, {"access_token": TOKEN, "session_token": SECRET})
        session = contract.sign_in(
            spec, STAGING, contract.account("member", MEMBER), send
        )
        self.assertTrue(session.problems)
        self.assertEqual(session.secret, SECRET)
        report = run_sweep(spec, CONFIG, STAGING, send, MEMBER, sleep=lambda _: None)
        self.assertTrue(
            next(e for e in report["roles"] if e["role"] == "member")["signIn"]
        )
        self.assertEqual(self.signed_out(calls)[-1], {"session_token": SECRET})

    def test_the_subset_signs_out_a_broken_sign_in(self):
        calls = []
        send = self.transport(calls, {"session_token": SECRET})
        results = run_subset(SPEC, CONFIG, STAGING, send, MEMBER)
        self.assertFalse(results[0]["ok"])
        self.assertEqual(self.signed_out(calls), [{"session_token": SECRET}])


class SubsetTests(unittest.TestCase):
    def test_not_configured_means_no_targets(self):
        api = FakeApi()
        self.assertEqual(run_subset(SPEC, CONFIG, STAGING, api, {}), [])
        self.assertEqual(api.calls, [])

    def test_the_subset_signs_in_reads_each_module_and_signs_out(self):
        api = FakeApi()
        results = run_subset(SPEC, CONFIG, STAGING, api, MEMBER)
        self.assertEqual(
            [r["id"] for r in results],
            ["sign-in", *(c["id"] for c in CONFIG["subset"]["checks"])],
        )
        self.assertTrue(all(r["ok"] for r in results), results)
        self.assertEqual(api.calls[-1][1], STAGING + SIGN_OUT_PATH)
        weather = next(c for c in api.gets() if "issued-products" in c[1])
        self.assertEqual(parse_qs(urlsplit(weather[1]).query), {"limit": ["1"]})
        summary = render_subset(
            results, environment="production", targets=CONFIG["targets"]
        )
        self.assertIn("passed", summary)

    def test_the_events_check_uses_an_events_app_session(self):
        api = FakeApi()
        results = run_subset(SPEC, CONFIG, STAGING, api, MEMBER, sleep=lambda _: None)
        self.assertTrue(all(r["ok"] for r in results), results)
        tickets = [c for c in api.gets() if c[1].endswith("/events/me/tickets")]
        self.assertEqual(tickets[0][2]["Authorization"], f"Bearer {APP_TOKEN}")
        self.assertEqual(len([c for c in api.calls if c[1].endswith(SIGN_OUT_PATH)]), 2)

    def test_a_failed_events_sign_in_fails_only_the_events_check(self):
        api = FakeApi(events_login_status=403)
        results = run_subset(SPEC, CONFIG, STAGING, api, MEMBER, sleep=lambda _: None)
        bad = {r["id"]: r for r in results if not r["ok"]}
        self.assertEqual(set(bad), {"sign-in-events", "events"})
        self.assertEqual(bad["events"]["problems"], ["not run"])

    def test_a_failed_sign_in_reports_the_rest_as_not_run(self):
        results = run_subset(
            SPEC, CONFIG, STAGING, FakeApi(password="another-test-password-02"), MEMBER
        )
        self.assertFalse(results[0]["ok"])
        self.assertTrue(all(r["ok"] is None for r in results[1:]))

    def test_probe_targets_name_each_endpoint_and_alert_only_on_repeats(self):
        broken = FakeApi(broken={"/api/v1/auth/users/me"})
        with patch.dict("os.environ", MEMBER, clear=False):
            rows = probe_results(STAGING, "staging", broken)
        statuses = {row["app"]: row["status"] for row in rows}
        self.assertEqual(statuses["api-contract-me"], "down")
        self.assertEqual(statuses["api-contract-sign-in"], "up")
        self.assertEqual({row["owner"] for row in rows}, {"barrels"})
        for row in rows:
            self.assertEqual(
                set(row) - {"latencyMs"},
                {
                    "app",
                    "owner",
                    "environment",
                    "timestamp",
                    "source",
                    "status",
                    "httpStatus",
                },
            )
        state, event = transition(None, statuses["api-contract-me"])
        self.assertIsNone(event, "one failed run never alerts")
        state, event = transition(state, "down")
        self.assertEqual(event, "opened")

    def test_probe_targets_are_off_without_the_account_or_the_files(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(probe_results(STAGING, "staging", FakeApi()), [])
        with (
            patch.dict("os.environ", MEMBER, clear=False),
            patch.object(contract, "CHECKS", CHECKS.with_name("missing.json")),
        ):
            self.assertEqual(probe_results(STAGING, "staging", FakeApi()), [])
        with patch.dict("os.environ", MEMBER, clear=False):
            self.assertEqual(
                probe_results("https://example.com", "staging", FakeApi()), []
            )

    def test_the_probe_runner_skips_pending_origins_and_maps_api_maintenance(self):
        api = {"environments": {"production": {"origin": "", "deployment": "pending"}}}
        self.assertEqual(check_contract(api, "production", run=lambda *a: ["ran"]), [])
        live = {
            "environments": {
                "production": {"origin": "https://api.barrels.gd", "deployment": "live"}
            }
        }
        self.assertEqual(
            check_contract(live, "production", run=lambda *a: ["ran"]), ["ran"]
        )
        window = {
            "start": "2026-12-07T00:00:00+00:00",
            "end": "2026-12-07T01:00:00+00:00",
        }
        self.assertEqual(maintenance_window({"api": window}, "api-contract-me"), window)
        self.assertIsNone(maintenance_window({"api": window}, "events"))


def json_reply(body, status=200):
    return Reply(status, "application/json", json.dumps(body).encode(), 5)


def fixture_contract():
    """A three-route contract of our own: sign-in, sign-out and one signed-in read."""
    ok = {"description": "ok"}
    return {
        "openapi": "3.1.0",
        "components": {
            "schemas": {
                "Login": {
                    "type": "object",
                    "required": ["access_token", "session_token"],
                    "properties": {
                        "access_token": {"type": "string"},
                        "session_token": {"type": "string"},
                    },
                },
                "Widget": {
                    "type": "object",
                    "required": ["id", "label"],
                    "properties": {
                        "id": {"type": "integer"},
                        "label": {"type": "string"},
                    },
                },
            }
        },
        "paths": {
            SIGN_IN_PATH: {
                "post": {
                    "responses": {
                        "200": {
                            "description": "ok",
                            "content": {
                                "application/json": {
                                    "schema": {"$ref": "#/components/schemas/Login"}
                                }
                            },
                        }
                    }
                }
            },
            SIGN_OUT_PATH: {"post": {"responses": {"200": ok}}},
            "/api/v1/demo/widgets": {
                "get": {
                    "operationId": "demoWidgets",
                    "security": [{"OAuth2PasswordBearer": []}],
                    "responses": {
                        "200": {
                            "description": "ok",
                            "content": {
                                "application/json": {
                                    "schema": {"$ref": "#/components/schemas/Widget"}
                                }
                            },
                        },
                        "401": ok,
                    },
                }
            },
        },
    }


class RehearsalTests(unittest.TestCase):
    """Rehearse the acceptance (#2927): a deliberately broken reply turns the
    nightly run red and names the endpoint. Fixture contract, no network, run
    through the same ``main`` the workflow calls, so the exit code is the signal."""

    PATH = "/api/v1/demo/widgets"

    def run_main(self, widget):
        import tempfile
        from pathlib import Path

        def api(method, url, headers, data=None):
            path = urlsplit(url).path
            if method == "POST" and path == SIGN_IN_PATH:
                return json_reply({"access_token": TOKEN, "session_token": SECRET})
            if method == "POST":
                return json_reply({})
            if headers.get("Authorization") != f"Bearer {TOKEN}":
                return json_reply({}, 401)
            return json_reply(widget)

        config = {
            "roles": {"member": "fixture account"},
            "sweep": {"approved": [self.PATH], "pauseSeconds": 0},
        }
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "openapi.json").write_text(json.dumps(fixture_contract()))
            (root / "checks.json").write_text(json.dumps(config))
            out = root / "summary.md"
            with (
                patch.dict("os.environ", MEMBER, clear=False),
                patch.object(contract, "urllib_transport", api),
                patch("builtins.print"),
                patch("time.sleep"),
            ):
                code = contract.main(
                    [
                        "--environment",
                        "staging",
                        "--contract",
                        str(root / "openapi.json"),
                        "--checks",
                        str(root / "checks.json"),
                        "--out",
                        str(out),
                    ]
                )
            return code, out.read_text()

    def test_a_reply_that_matches_the_contract_keeps_the_run_green(self):
        code, summary = self.run_main({"id": 1, "label": "ok"})
        self.assertEqual(code, 0, summary)
        self.assertNotIn("FAILED", summary)

    def test_a_broken_reply_fails_the_run_and_names_the_endpoint(self):
        for broken in ({"id": 1}, {"id": "one", "label": "x"}):
            with self.subTest(broken=broken):
                code, summary = self.run_main(broken)
                self.assertEqual(code, 1, summary)
                self.assertIn("FAILED", summary)
                self.assertIn(f"`GET {self.PATH}`", summary)
                self.assertNotIn(TOKEN, summary)
                self.assertNotIn(PASSWORD, summary)


if __name__ == "__main__":
    unittest.main()
