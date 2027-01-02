"""Contract-level invariants for FastAPI, Kubb, and AI consumers."""

import json
import re
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.routing import APIRoute, iter_route_contexts

from src.eregister import entries
from src.eregister.schemas import EregisterValidationError
from src.main import app


def _operations() -> Iterator[tuple[str, str, dict[str, Any]]]:
    methods = {"get", "post", "put", "patch", "delete", "options", "head", "trace"}
    for path, path_item in app.openapi()["paths"].items():
        for method, operation in path_item.items():
            if method in methods and isinstance(operation, dict):
                yield path, method, operation


def _has_success_response(operation: dict[str, Any]) -> bool:
    responses = operation.get("responses", {})
    if any(status.startswith("3") for status in responses):
        return True
    for status, response in responses.items():
        if not status.startswith("2"):
            continue
        if status == "204":
            return True
        for media_type, media in response.get("content", {}).items():
            if media_type != "application/json":
                return True
            if media.get("schema"):
                return True
    return False


def _inline_enums(value: Any, location: str = "") -> Iterator[str]:
    if isinstance(value, dict):
        if (
            "enum" in value
            and "$ref" not in value
            and ("/properties/" in location or "/parameters" in location)
        ):
            yield location
        for key, child in value.items():
            yield from _inline_enums(child, f"{location}/{key}")
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from _inline_enums(child, f"{location}[{index}]")


def test_the_committed_document_matches_the_routes() -> None:
    """Compares the text, order included, like CI's "API Documentation" job, so a
    forgotten update shows before the push. The title comes from the environment."""
    text = (Path(__file__).parents[1] / "openapi.json").read_text(encoding="utf-8")
    committed = json.loads(text)
    document = app.openapi()
    current = {
        **document,
        "info": {**document["info"], "title": committed["info"]["title"]},
    }
    if json.dumps(current, indent=2) == text:
        return
    now = json.loads(json.dumps(current))
    stale = [
        name
        for was, new in (
            (committed["paths"], now["paths"]),
            (committed["components"]["schemas"], now["components"]["schemas"]),
        )
        for name in sorted({*was, *new})
        if was.get(name) != new.get(name)
    ]
    pytest.fail(
        "openapi.json is out of date (skill api-change): "
        f"{stale or 'the order or another part differs'}"
    )


def test_openapi_document_metadata_is_complete() -> None:
    document = app.openapi()
    assert document["info"]["description"]
    assert document["info"]["contact"]
    assert document["info"]["license"]
    assert document["servers"]
    assert document["tags"]
    assert all(tag.get("description") for tag in document["tags"])


def test_operation_ids_are_unique_and_client_safe() -> None:
    operations = list(_operations())
    operation_ids = [operation["operationId"] for _, _, operation in operations]
    assert len(operation_ids) == len(set(operation_ids))
    assert all(
        re.fullmatch(r"[a-z][A-Za-z0-9]+", operation_id)
        for operation_id in operation_ids
    )
    assert all("_api_v1_" not in operation_id for operation_id in operation_ids)


def test_operations_are_described_and_have_success_responses() -> None:
    offenders = []
    for path, method, operation in _operations():
        description = operation.get("description") or ""
        if not description:
            offenders.append(f"{method.upper()} {path}: description")
        if "HTTP " in description and " operation at " in description:
            offenders.append(f"{method.upper()} {path}: synthetic description")
        if not _has_success_response(operation):
            offenders.append(f"{method.upper()} {path}: success response")
    assert not offenders, "OpenAPI operations missing contract metadata: " + ", ".join(
        offenders
    )


def _missing_error_responses() -> set[str]:
    offenders = set()
    for _path, _method, operation in _operations():
        addressed = any(
            parameter.get("in") == "path"
            for parameter in operation.get("parameters", [])
        )
        if not operation.get("security") and not addressed:
            continue
        responses = operation.get("responses", {})
        if not any(code.startswith("4") and code != "422" for code in responses):
            offenders.add(operation["operationId"])
    return offenders


def test_operations_document_error_responses() -> None:
    # Authenticated or path-addressed operations must document a 4xx; spread
    # the constants from src/openapi_responses.py into the route's responses=.
    offenders = sorted(_missing_error_responses())
    assert not offenders, "Operations missing a documented 4xx response: " + ", ".join(
        offenders
    )


def test_documented_error_responses_have_a_body_schema() -> None:
    # Every documented 4xx names its body model (ApiError, ErrorMessage or a
    # domain error model). 422 is excluded: it already documents
    # HTTPValidationError. Constants live in src/openapi_responses.py.
    offenders = []
    for path, method, operation in _operations():
        for status, response in operation.get("responses", {}).items():
            if not status.startswith("4") or status == "422":
                continue
            schemas = [
                media.get("schema") for media in response.get("content", {}).values()
            ]
            if not any(schemas):
                offenders.append(f"{method.upper()} {path} {status}")
    assert not offenders, "4xx responses without a body schema: " + ", ".join(offenders)


# Operations whose 422 can carry the structured SYNOP refusal
# (``entries.require_valid_synop``), and those whose 422 is a plain string.
SYNOP_REFUSAL_OPERATIONS = {
    "eregisterCreateRegisterObservation",
    "eregisterCorrectRegisterObservation",
    "eregisterAcceptRegisterObservation",
}
PLAIN_422_OPERATIONS = {
    "eregisterReviewRegisterObservation",
    "eregisterRejectRegisterObservation",
    "eregisterReopenRegisterObservation",
    "eregisterEmailRegisterObservation",
    "eregisterPublishRegisterObservation",
}


def _422_refs(operation: dict[str, Any]) -> set[str]:
    schema = operation["responses"]["422"]["content"]["application/json"]["schema"]
    return {
        option["$ref"].rsplit("/", 1)[-1] for option in schema.get("anyOf", [schema])
    }


def test_eregister_observation_422s_name_their_bodies() -> None:
    # The SYNOP refusal is {"detail": {"message", "issues"}}, not a string; a
    # malformed request on the same route answers the request validation 422.
    seen = {}
    for _path, _method, operation in _operations():
        if operation["operationId"] in SYNOP_REFUSAL_OPERATIONS | PLAIN_422_OPERATIONS:
            seen[operation["operationId"]] = _422_refs(operation)
    expected_refusal = {"EregisterValidationError", "ValidationErrorResponse"}
    expected_plain = {"ApiError", "ValidationErrorResponse"}
    assert seen == {
        **dict.fromkeys(SYNOP_REFUSAL_OPERATIONS, expected_refusal),
        **dict.fromkeys(PLAIN_422_OPERATIONS, expected_plain),
    }
    components = app.openapi()["components"]["schemas"]
    detail = components["SynopValidationErrorDetail"]
    assert detail["required"] == ["message", "issues"]
    assert detail["properties"]["issues"]["items"] == {
        "$ref": "#/components/schemas/SynopValidationIssue"
    }


def test_urgent_snooze_refusals_are_409_with_their_body() -> None:
    # The refusal is {"detail", "code"} on 409; the 422 stays the request
    # validation error alone, so the contract of that status is unchanged.
    operations = {
        "notificationsCreateNotificationSnooze",
        "notificationsUpdateNotificationSetting",
    }
    for _path, _method, operation in _operations():
        if operation["operationId"] not in operations:
            continue
        refusal = operation["responses"]["409"]["content"]["application/json"]["schema"]
        assert refusal == {"$ref": "#/components/schemas/SnoozeRefusalBody"}
        assert _422_refs(operation) == {"ValidationErrorResponse"}
    body = app.openapi()["components"]["schemas"]["SnoozeRefusalBody"]
    assert set(body["required"]) == {"detail", "code"}


def test_the_synop_refusal_body_matches_its_documented_model() -> None:
    # The runtime body is built from the model; this pins that it validates.
    observed = datetime(2026, 7, 7, 12, tzinfo=UTC)
    try:
        entries.require_valid_synop({"day": "123"}, observed)
    except HTTPException as exc:
        refused_status = exc.status_code
        assert refused_status == 422
        body = EregisterValidationError.model_validate({"detail": exc.detail})
    else:
        raise AssertionError("an invalid workbook must be refused")
    assert body.detail.message.startswith("Observation does not pass validation")
    assert [(i.field, i.code) for i in body.detail.issues] == [("day", "invalid_value")]


JSON_ERROR_REF = re.compile(r'"#/components/schemas/(ApiError|ErrorMessage)"')


def test_json_error_models_are_declared_as_application_json() -> None:
    # ApiError and ErrorMessage are JSON envelopes. On an HTML or other non-JSON
    # route FastAPI files a response model under the route's own media type, so
    # a JSON error model under text/html is wrong. Such routes declare their
    # error body as text/html, or name application/json explicitly.
    offenders = []
    for path, method, operation in _operations():
        for status, response in operation.get("responses", {}).items():
            if not status.startswith("4"):
                continue
            for media_type, media in response.get("content", {}).items():
                if media_type == "application/json":
                    continue
                if JSON_ERROR_REF.search(json.dumps(media.get("schema", {}))):
                    offenders.append(f"{method.upper()} {path} {status} ({media_type})")
    assert not offenders, "JSON error models under a non-JSON media type: " + ", ".join(
        offenders
    )


def test_request_bodies_are_named_component_references() -> None:
    # An anonymous request schema (inline object, array or union) gives the
    # generated client an unnamed type. Each body must $ref a named component.
    offenders = []
    for path, method, operation in _operations():
        request_body = operation.get("requestBody") or {}
        for media_type, media in request_body.get("content", {}).items():
            reference = media.get("schema", {}).get("$ref", "")
            if not reference.startswith("#/components/schemas/"):
                offenders.append(f"{method.upper()} {path} ({media_type})")
    assert not offenders, "Anonymous request bodies: " + ", ".join(offenders)


def test_openapi_has_no_anonymous_enums() -> None:
    offenders = list(
        _inline_enums(
            app.openapi().get("components", {}).get("schemas", {}), "components"
        )
    )
    assert not offenders, "Anonymous OpenAPI enums: " + ", ".join(offenders)


def _missing_response_models(application: FastAPI) -> list[str]:
    raw_response_exemptions = {
        # File/image downloads and XML feeds deliberately return Response objects.
        "download_document",
        "download_my_read_sign_document",
        "download_read_sign_document",
        "download_signed_document",
        "download_blank_form",
        "weather_image",
        "archive_asset",
        # Public satellite images are a file or a short-lived signed redirect.
        "image",
        # Public CAP attachments redirect to short-lived signed storage URLs.
        "download_public_attachment",
        # Public organisation images redirect to short-lived signed storage URLs.
        "public_file",
        # Profile photos redirect to short-lived signed storage URLs (#1303).
        "show_profile_image",
        "show_my_profile_image",
        # Subscription links redirect to the list's site with a result.
        "confirm_subscription",
        # Unsubscribe: the emailed link redirects to the HTML confirmation page; the
        # POST answers with a small HTML result page (mail clients need no body).
        "unsubscribe",
        "unsubscribe_confirm_page",
        "stop_subscription",
        "get_scalar_docs",
        "read_rss",
        "read_cap_xml",
        # Staff download of one alert's CAP XML from the warning desk.
        "read_alert_xml",
        "preview_product_pdf",
        "product_revision_pdf",
        # The public sheet of an issued product (its permanent page links it).
        "public_product_pdf",
        # HR previews and attendance exports return authenticated Python PDFs.
        "read_week_pdf",
        "preview_leave_request_pdf",
        "preview_absentee_report_pdf",
        "preview_shift_swap",
        "preview_status_report_pdf",
        "preview_parking_permit",
        # Invoicing renders the authenticated invoice PDF on demand.
        "download_invoice_pdf",
        # Events settlement export is a CSV download.
        "get_settlement_csv",
        # Payments reconciliation export is a CSV download.
        "admin_get_reconciliation_csv",
        # CAP warning statistics export is a CSV download.
        "export_statistics_csv",
        # Payroll inputs export is a CSV download (quantities only).
        "export_pay_period_csv",
        # Analytics daily totals export is a CSV download (counts only, ADR-0075).
        "export_analytics_csv",
        # Payslip PDF and payroll bank and GL files.
        "download_payslip_pdf",
        "export_bank_csv",
        "export_gl_csv",
        # Printix organiser scan list: a streamed CSV download (printed numbers only).
        "export_org_scans_endpoint",
        # GMS data exports (#2906): streamed CSV or JSON downloads.
        "export_products",
        "export_register_observations",
        # Download your data (#2921): the person's own file, JSON or HTML, as an attachment.
        "download_my_data",
        "download_closed_account_data",
        # A booking's iCalendar file (text/calendar).
        "get_public_booking_ics",
        # A business's subscribed calendar feed (text/calendar, private cache).
        "get_public_calendar_feed",
    }
    return [
        route.name
        for route in iter_route_contexts(application.routes)
        if isinstance(route.original_route, APIRoute)
        and route.include_in_schema
        and route.status_code != 204
        and route.response_model is None
        and route.name not in raw_response_exemptions
    ]


def test_model_guard_checks_nested_included_routers() -> None:
    application = FastAPI()
    parent = APIRouter()
    child = APIRouter()

    @child.get("/untyped", response_model=None)
    def untyped() -> dict[str, str]:
        return {"message": "unvalidated"}

    parent.include_router(child, prefix="/child")
    application.include_router(parent, prefix="/parent")
    assert _missing_response_models(application) == ["untyped"]


def test_api_schema_routes_use_explicit_models_or_documented_raw_responses() -> None:
    offenders = _missing_response_models(app)
    assert not offenders, "Routes missing response_model: " + ", ".join(offenders)


def test_model_guard_respects_schema_visibility_and_no_content() -> None:
    application = FastAPI()
    hidden = APIRouter()

    @hidden.get("/hidden", response_model=None)
    def hidden_endpoint() -> dict[str, str]:
        return {}

    application.include_router(hidden, include_in_schema=False)

    @application.delete("/empty", status_code=204)
    def empty() -> None:
        return None

    @application.get("/typed")
    def typed() -> dict[str, str]:
        return {"message": "validated"}

    assert _missing_response_models(application) == []


def test_model_guard_visits_every_openapi_operation() -> None:
    visited = {
        (route.path_format, method.lower())
        for route in iter_route_contexts(app.routes)
        if isinstance(route.original_route, APIRoute) and route.include_in_schema
        for method in route.methods or set()
    }
    assert visited
    assert visited == {(path, method) for path, method, _ in _operations()}


def test_every_organisation_route_declares_the_missing_header_400() -> None:
    """The organisation dependency answers 400 once, so every `/org` route lists it (#3090)."""
    org_operations = [
        (path, method, operation)
        for path, method, operation in _operations()
        if any(
            parameter.get("name") == "X-Barrels-Organisation"
            for parameter in operation.get("parameters", [])
        )
    ]
    assert org_operations
    missing = [
        f"{method.upper()} {path}"
        for path, method, operation in org_operations
        if "400" not in operation["responses"]
    ]
    assert not missing, missing
    # A route that spelled its own 400 keeps its text.
    schema = app.openapi()["paths"]["/api/v1/commerce/org/settings"]["put"]
    assert schema["responses"]["400"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ApiError"
    }


def test_every_bearer_route_declares_401_and_account_routes_403() -> None:
    """The shared auth dependencies answer 401 and 403, so no signed-in route omits them (#3090)."""
    missing = []
    for path, method, operation in _operations():
        schemes = {name for item in operation.get("security", []) for name in item}
        if not schemes:
            continue
        if "401" not in operation["responses"]:
            missing.append(f"{method.upper()} {path} 401")
        if "OAuth2PasswordBearer" in schemes and ("403" not in operation["responses"]):
            missing.append(f"{method.upper()} {path} 403")
    assert not missing, missing


def test_portal_access_reads_declare_the_refused_account_403() -> None:
    """An unapproved account, or a session without its second step, gets 403 here (#4517)."""
    paths = app.openapi()["paths"]
    for path in (
        "/api/v1/janitorial/access",
        "/api/v1/transport/access",
        "/api/v1/transport/timetable/current",
    ):
        refused = paths[path]["get"]["responses"]["403"]
        assert refused["content"]["application/json"]["schema"] == {
            "$ref": "#/components/schemas/ApiError"
        }, path


def test_a_leave_decision_declares_its_refusal_400() -> None:
    path = "/api/v1/hr/leave-requests/{leave_request_id}/action"
    refused = app.openapi()["paths"][path]["patch"]["responses"]["400"]
    assert refused["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ApiError"
    }


def test_declared_shared_errors_have_the_error_body() -> None:
    from src.openapi_responses import declare_shared_errors

    document: dict[str, Any] = {
        "paths": {
            "/x": {
                "get": {
                    "parameters": [
                        {"name": "X-Barrels-Organisation", "in": "header"},
                    ],
                    "security": [{"OAuth2PasswordBearer": []}],
                    "responses": {"200": {"description": "ok"}},
                },
                "post": {
                    "security": [{"TicketingPairing": []}],
                    "responses": {"403": {"description": "own"}},
                },
            }
        }
    }
    declare_shared_errors(document)
    get = document["paths"]["/x"]["get"]["responses"]
    assert set(get) == {"200", "400", "401", "403"}
    post = document["paths"]["/x"]["post"]["responses"]
    assert set(post) == {"401", "403"}
    assert post["403"] == {"description": "own"}
