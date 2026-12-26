from datetime import UTC, datetime

import pytest

from src.main import app
from src.wxproducts import validation
from src.wxproducts.dependencies import ProductAuthor, get_author
from src.wxproducts.schemas import ProductPreviewInputAdapter
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_validation import NOW, body, complete


def payload(kind="marine", **changes):
    return ProductPreviewInputAdapter.validate_python(
        {
            "kind": kind,
            "values": complete(kind),
            "expectedRevision": 0,
            "changeSummary": "",
        }
        | changes
    )


def test_normalizes_schedule_without_changing_input():
    request = payload(
        "evening",
        values=complete("evening")
        | {"issuedAt": "2026-12-30T09:00", "day4Date": "wrong"},
    )
    result = validation.preview(request, now=datetime(2026, 12, 30, tzinfo=UTC))
    assert result.errors == []
    assert result.values["issuedAt"] == "2026-12-30T18:00"
    assert result.values["day4Date"] == "2027-01-03"
    assert request.values["day4Date"] == "wrong"


def test_signed_in_forecaster_and_fixed_forecast_area():
    request = payload(
        "morning",
        values=complete("morning")
        | {"area": "Somewhere else", "forecaster": "Typed name"},
    )
    result = validation.preview(request, now=NOW, forecaster="Signed In")
    assert result.values["area"] == validation.FORECAST_AREA
    assert result.values["forecaster"] == "Signed In"
    marine = validation.preview(payload(), now=NOW, forecaster="Signed In")
    assert marine.values["forecaster"] == "Signed In"
    assert marine.values["area"] == complete("marine")["area"]


@pytest.mark.parametrize("kind", ["morning", "midday", "evening"])
def test_forecast_definition_can_explain_a_term_with_an_example(kind):
    definition = (
        "Several spells in a short time. For example, three showers in one hour."
    )
    values = complete(kind) | {"word": "Frequent showers", "definition": definition}
    revision = {"expectedRevision": 4, "changeSummary": "Test revision"}
    preview = validation.preview(payload(kind, values=values, **revision), now=NOW)
    assert preview.errors == []
    assert preview.values["definition"] == definition
    assert validation.validate(body(kind, values=values, **revision), now=NOW) == []


@pytest.mark.parametrize(
    "definition",
    ["EXAMPLE ONLY — replace this wording", "For example, two spells. Example draft"],
)
def test_forecast_definition_still_flags_placeholder_text(definition):
    values = complete("morning") | {"definition": definition}
    preview = validation.preview(payload("morning", values=values), now=NOW)
    assert preview.errors == [
        "Word of the day: Meaning contains example draft wording. Replace it before publishing."
    ]


def test_checks_publication_content_but_not_review_acknowledgement():
    assert validation.preview(payload(), now=NOW).errors == []
    expired = validation.preview(payload(), now=datetime(2026, 10, 1, tzinfo=UTC))
    assert "An expired product cannot be published" in expired.errors
    invalid = validation.preview(payload(values={}), now=NOW)
    assert invalid.errors
    assert "Review the preview before publishing" not in invalid.errors
    assert (
        "Describe this issue or revision"
        in validation.preview(payload(expectedRevision=1), now=NOW).errors
    )
    # A successful preview cannot bypass acknowledgement at the write boundary.
    assert "Review the preview before publishing" in validation.validate(
        body(reviewed=False), now=NOW
    )


@pytest.mark.parametrize(
    ("values", "error"),
    [
        ({"forged": "yes"}, "Unknown product field"),
        (
            complete("marine") | {"synopsis": "Example draft"},
            "Replace example draft wording before publishing",
        ),
    ],
)
def test_rejects_unknown_fields_and_example_text(values, error):
    assert error in validation.preview(payload(values=values), now=NOW).errors


@pytest.mark.usefixtures("db_async")
async def test_preview_endpoint_requires_kind_access(async_client, actor):
    async def author():
        return ProductAuthor(actor, ["marine"])

    app.dependency_overrides[get_author] = author
    try:
        response = await async_client.post(
            "/api/v1/wxproducts/products/preview",
            json=payload().model_dump(mode="json"),
        )
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["kind"] == "marine"
        assert "checked_at" in response.json()
        denied = await async_client.post(
            "/api/v1/wxproducts/products/preview",
            json=payload("evening").model_dump(mode="json"),
        )
        assert denied.status_code == 403
    finally:
        app.dependency_overrides.pop(get_author, None)


@pytest.mark.usefixtures("db_async")
async def test_anonymous_preview_is_denied(async_client):
    response = await async_client.post(
        "/api/v1/wxproducts/products/preview", json=payload().model_dump(mode="json")
    )
    assert response.status_code == 401
