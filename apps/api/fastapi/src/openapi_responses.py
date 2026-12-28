"""Reusable OpenAPI error-response declarations for route decorators.

Spread them into a route's ``responses=`` so the contract (and the generated
client) documents the errors the route can actually return, e.g.
``responses={**AUTHENTICATED, **NOT_FOUND}``. tests/test_openapi_contract.py
requires a documented 4xx on every authenticated or path-addressed operation,
a body schema on every documented 4xx except 422, and a JSON error model only
under application/json.

Runtime bodies (verified in tests/test_error_response_bodies.py): application
and HTTP errors are ``{"detail": "<string>"}`` (ApiError). The rate limiter's
429 is ``{"error": "<string>"}`` (ErrorMessage), and a 429 from an application
lockout is ``{"detail": ...}``, so a 429 documents either shape.
eRegister names its 422 bodies in ``src/eregister/router.py``
(``EregisterValidationError`` for a refused SYNOP, ``ApiError`` for a missing
reason), each beside the request validation body.

HTML routes (response_class=HTMLResponse) use ``html_error`` or ``as_json``
instead, because FastAPI files a ``model`` under the route's own media type.
"""

from typing import Any

from pydantic import Field

from src.models import ApiError, ErrorMessage

type ResponseMap = dict[int | str, dict[str, Any]]

#: A 429 is either the rate limiter's ``{"error"}`` or an application lockout's
#: ``{"detail"}``. Documented as the union so neither shape is claimed away.
RateLimitedBody = ApiError | ErrorMessage


class StepUpRefusalBody(ApiError):
    """A 403 from a route that can ask for a recent code (ADR-0070): the readable
    ``detail``, and ``code`` when a code is what is missing."""

    code: str | None = Field(
        default=None,
        description="`step_up_required` when a recent code is needed; left out for "
        "every other refusal. Match on this, never on detail.",
    )


UNAUTHENTICATED: ResponseMap = {
    401: {"model": ApiError, "description": "Missing or invalid credentials"},
}
AUTHENTICATED: ResponseMap = {
    **UNAUTHENTICATED,
    403: {
        "model": ApiError,
        "description": "Account not permitted: inactive, not yet approved, "
        "or lacking the required permission",
    },
}
NOT_FOUND: ResponseMap = {404: {"model": ApiError, "description": "Resource not found"}}
CONFLICT: ResponseMap = {
    409: {"model": ApiError, "description": "Request conflicts with current state"},
}
BAD_REQUEST: ResponseMap = {
    400: {"model": ApiError, "description": "Malformed request"}
}


def as_json(responses: ResponseMap) -> ResponseMap:
    """Re-declare JSON error responses on an HTML route, naming application/json.

    The ``model`` is dropped, so FastAPI does not file it under text/html.
    """
    return {
        status: {
            "description": response["description"],
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/ApiError"}
                }
            },
        }
        for status, response in responses.items()
    }


def html_error(description: str) -> ResponseMap:
    """A 4xx whose body is an HTML page (not JSON), so no JSON error model applies."""
    return {
        400: {
            "description": description,
            "content": {"text/html": {"schema": {"type": "string"}}},
        }
    }


#: Header that names the organisation on every ``/org`` route (ADR-0022).
ORGANISATION_HEADER_NAME = "X-Barrels-Organisation"
#: The account sign-in scheme; its refused account answers 403 too. ``HTTPBearer``
#: is left out: Events app sessions use it and are not "accounts" (ADR-0016).
_ACCOUNT_SCHEMES = frozenset({"OAuth2PasswordBearer"})
_HTTP_METHODS = frozenset({"get", "put", "post", "delete", "patch", "options", "head"})


def _error(description: str) -> dict[str, Any]:
    return {
        "description": description,
        "content": {
            "application/json": {"schema": {"$ref": "#/components/schemas/ApiError"}}
        },
    }


def declare_shared_errors(schema: dict[str, Any]) -> None:
    """Declare, once, the statuses the shared dependencies answer (#3090).

    - An operation that takes the ``X-Barrels-Organisation`` header answers 400
      when the header is missing or blank (``resolve_org_context``), so every
      ``/org`` route lists it without repeating it.
    - An operation with a security requirement answers 401 for a missing
      or invalid token, and an account sign-in (``OAuth2PasswordBearer``) 403 for an inactive or unapproved account
      (``get_authenticated_user``).

    A status the route already declares is left as written."""
    for path_item in schema.get("paths", {}).values():
        for method, operation in path_item.items():
            if method not in _HTTP_METHODS or not isinstance(operation, dict):
                continue
            responses = operation.setdefault("responses", {})
            headers = {
                parameter.get("name", "").lower()
                for parameter in operation.get("parameters", [])
                if parameter.get("in") == "header"
            }
            if ORGANISATION_HEADER_NAME.lower() in headers:
                responses.setdefault(
                    "400",
                    _error("The X-Barrels-Organisation header is missing or blank"),
                )
            requirements = operation.get("security") or []
            if requirements:
                responses.setdefault("401", _error("Missing or invalid credentials"))
            if any(
                name in _ACCOUNT_SCHEMES
                for requirement in requirements
                for name in requirement
            ):
                responses.setdefault(
                    "403",
                    _error(
                        "Account not permitted: inactive, not yet approved, "
                        "or lacking the required permission"
                    ),
                )
