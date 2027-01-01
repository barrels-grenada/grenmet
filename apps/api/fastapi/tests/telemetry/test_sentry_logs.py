"""What a real Sentry client sends: logs without values, and no headers to others."""

import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager

import httpx
import sentry_sdk
from sentry_sdk.envelope import Envelope
from sentry_sdk.integrations.logging import LoggingIntegration
from sentry_sdk.transport import Transport

from src.telemetry import LOG_BODY_LIMIT, scrub_sentry_log, sentry_options


@contextmanager
def _sentry_on(transport: type[Transport]) -> Iterator[None]:
    """A real client with our options; the client from before is back afterwards.

    Another ``init()`` at the end would leave a client whose integrations change the
    requests of later tests.
    """
    scope = sentry_sdk.get_global_scope()
    before = scope.client
    sentry_sdk.init(
        dsn="https://key@o0.ingest.sentry.io/0",
        transport=transport,
        **sentry_options(),
    )
    try:
        yield
    finally:
        scope.client.close()
        scope.set_client(before)


def _log(body: str, **attributes: object) -> dict[str, object]:
    return {
        "severity_text": "warn",
        "severity_number": 13,
        "body": body,
        "attributes": {
            "logger.name": "src.operations.router",
            "code.file.path": "src/operations/router.py",
            "code.line.number": 104,
            "sentry.environment": "staging",
            "sentry.origin": "auto.log.stdlib",
            **attributes,
        },
        "time_unix_nano": 1,
        "trace_id": None,
    }


def test_template_replaces_the_formatted_body_and_text_values_are_dropped():
    log = _log(
        "Invite for pat@example.com failed after 3 tries",
        **{
            "sentry.message.template": "Invite for %s failed after %d tries",
            "sentry.message.parameter.0": "pat@example.com",
            "sentry.message.parameter.1": 3,
        },
    )
    result = scrub_sentry_log(log, {})
    assert result["body"] == "Invite for <text> failed after 3 tries"
    assert "pat@example.com" not in json.dumps(result)
    assert not any(key.startswith("sentry.message.") for key in result["attributes"])


def test_named_parameters_and_literal_percent_signs():
    log = _log(
        "x",
        **{
            "sentry.message.template": "%(name)s at %(pct)d%% load",
            "sentry.message.parameter.name": "Pat Observer",
            "sentry.message.parameter.pct": 93,
        },
    )
    assert scrub_sentry_log(log, {})["body"] == "<text> at 93% load"


def test_booleans_are_text_not_numbers():
    log = _log(
        "x",
        **{
            "sentry.message.template": "enabled=%s",
            "sentry.message.parameter.0": True,
        },
    )
    assert scrub_sentry_log(log, {})["body"] == "enabled=<text>"


def test_untemplated_bodies_lose_emails_and_long_numbers():
    result = scrub_sentry_log(
        _log("Call +1 (473) 444-4142 or mail duty@gms.gd about 2 alerts"), {}
    )
    assert result["body"] == "Call <number> or mail <email> about 2 alerts"


def test_long_bodies_are_capped():
    result = scrub_sentry_log(_log("a" * (LOG_BODY_LIMIT + 50)), {})
    assert len(result["body"]) == LOG_BODY_LIMIT


def test_only_technical_attributes_and_internal_ids_are_kept():
    result = scrub_sentry_log(
        _log(
            "User created",
            email="pat@example.com",
            user_id="0b9f0c1e-1d2f-4a5b-8c6d-7e8f9a0b1c2d",
            request_id="req_123",
            actor_id="not an id with spaces",
            error_type="OperationalError",
            number="INV-2026-0042",
        ),
        {},
    )
    attributes = result["attributes"]
    assert attributes["user_id"] == "0b9f0c1e-1d2f-4a5b-8c6d-7e8f9a0b1c2d"
    assert attributes["request_id"] == "req_123"
    assert attributes["error_type"] == "OperationalError"
    assert attributes["logger.name"] == "src.operations.router"
    assert attributes["code.line.number"] == 104
    for dropped in ("email", "actor_id", "number"):
        assert dropped not in attributes


def test_code_name_fields_must_look_like_code_names():
    result = scrub_sentry_log(
        _log("x", area="hr.leave", error_type="Booking for Jane Doe"), {}
    )
    assert result["attributes"]["area"] == "hr.leave"
    assert "error_type" not in result["attributes"]


def test_api_and_worker_send_warnings_and_errors_as_logs(monkeypatch):
    monkeypatch.delenv("SENTRY_LOGS_ENABLED", raising=False)
    options = sentry_options()
    assert options["enable_logs"] is True
    assert options["before_send_log"] is scrub_sentry_log
    [integration] = options["integrations"]
    assert isinstance(integration, LoggingIntegration)
    assert integration._sentry_logs_handler.level == logging.WARNING


def test_logs_can_be_switched_off(monkeypatch):
    monkeypatch.setenv("SENTRY_LOGS_ENABLED", "false")
    assert sentry_options()["enable_logs"] is False


def test_a_real_warning_reaches_the_transport_scrubbed_and_info_does_not():
    """End to end through the SDK: level threshold, hook and envelope."""
    sent: list[dict[str, object]] = []

    class Capture(Transport):
        def capture_envelope(self, envelope: Envelope) -> None:
            for item in envelope.items:
                if item.type == "log":
                    sent.extend(item.payload.json["items"])

    before = sentry_sdk.get_global_scope().client
    with _sentry_on(Capture):
        logger = logging.getLogger("tests.sentry_logs")
        logger.setLevel(logging.INFO)
        logger.info("Routine note for %s", "pat@example.com")
        logger.warning("Invite for %s failed after %d tries", "pat@example.com", 3)
        sentry_sdk.flush()
    bodies = [item["body"] for item in sent]
    assert bodies == ["Invite for <text> failed after 3 tries"]
    assert "pat@example.com" not in json.dumps(sent)
    assert sentry_sdk.get_global_scope().client is before


async def test_requests_to_other_services_carry_no_trace_headers():
    class Nowhere(Transport):
        def capture_envelope(self, envelope: Envelope) -> None:
            pass

    requests: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200)

    before = sentry_sdk.get_global_scope().client
    with _sentry_on(Nowhere), sentry_sdk.start_transaction(name="test"):
        async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
            await client.get("https://service.example/hook")
    [request] = requests
    assert "sentry-trace" not in request.headers
    assert "baggage" not in request.headers
    assert sentry_sdk.get_global_scope().client is before


def test_a_default_limit_line_keeps_its_route_template_and_bucket_kind():
    log = _log(
        "x",
        bucket_kind="connecting",
        route_template="/cases/org/{case_id}",
    )
    attributes = scrub_sentry_log(log, {})["attributes"]
    assert attributes["bucket_kind"] == "connecting"
    assert attributes["route_template"] == "/cases/org/{case_id}"


def test_a_route_template_that_is_not_one_is_dropped():
    log = _log("x", route_template="/x?email=pat@example.com")
    assert "route_template" not in scrub_sentry_log(log, {})["attributes"]
