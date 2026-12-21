"""The impact-based matrix (WMO-No. 1150): grid, hazard library, suggestions."""

import uuid
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Permission, Role, User
from src.exceptions import AuthorizationError, NotFoundError
from src.hazard_library import ibf_suggest, profiles
from src.hazard_library.schemas import CapProfileDefinition, CapProfileSave
from src.utils import risk_matrix as ibf
from tests.factories import make_user
from tests.hazard_library.test_profiles import definition
from tests.hazard_library.test_profiles import profile_session as profile_session

pytestmark = pytest.mark.asyncio

# WMO-No. 1150, figure 2 (UK Met Office): rows from "Very low" to "High" likelihood,
# columns from "Minimal" to "Severe" impact.
WMO_FIGURE = {
    "Very low": ["green", "green", "yellow", "yellow"],
    "Low": ["green", "green", "yellow", "orange"],
    "Medium": ["green", "yellow", "orange", "orange"],
    "High": ["green", "yellow", "orange", "red"],
}
# A stricter grid for the library tests: only the top-right cell is red.
CUSTOM_GRID = [
    ["green", "green", "green", "green"],
    ["green", "green", "green", "yellow"],
    ["green", "green", "yellow", "orange"],
    ["green", "yellow", "orange", "red"],
]


def test_the_standard_grid_is_the_wmo_figure() -> None:
    assert {
        name: list(row)
        for name, row in zip(ibf.LIKELIHOODS, ibf.WMO_MATRIX, strict=True)
    } == WMO_FIGURE


def test_every_cell_is_read_by_likelihood_and_impact() -> None:
    for likelihood, row in WMO_FIGURE.items():
        for impact, colour in zip(ibf.IMPACTS, row, strict=True):
            assert ibf.colour_for(likelihood, impact) == colour
    assert ibf.colour_for("High", "Severe", CUSTOM_GRID) == "red"
    assert ibf.colour_for("Very low", "Severe", CUSTOM_GRID) == "green"


def test_unknown_axes_are_refused() -> None:
    with pytest.raises(ValueError, match="likelihood"):
        ibf.colour_for("Certain", "Minor")
    with pytest.raises(ValueError, match="impact"):
        ibf.colour_for("Low", "Extreme")


def test_a_grid_must_have_the_right_shape_known_colours_and_rise_only() -> None:
    assert ibf.matrix_errors(ibf.WMO_MATRIX) == []
    assert ibf.matrix_errors(CUSTOM_GRID) == []
    assert ibf.matrix_errors([["green"] * 4] * 3)
    purple = [list(row) for row in WMO_FIGURE.values()]
    purple[3][3] = "purple"
    assert any("purple" in e for e in ibf.matrix_errors(purple))
    milder_right = [list(row) for row in WMO_FIGURE.values()]
    milder_right[3] = ["green", "orange", "yellow", "red"]
    assert any("impact" in e and "milder" in e for e in ibf.matrix_errors(milder_right))
    milder_up = [list(row) for row in WMO_FIGURE.values()]
    milder_up[0][0] = "yellow"
    assert any("likelihood" in e for e in ibf.matrix_errors(milder_up))


def with_matrix_content(complete: bool = True, **extra: Any) -> CapProfileDefinition:
    data = definition(True).model_dump(mode="json")
    subtype = data["subtypes"][0]
    subtype["impact_levels"] = [
        {
            "impact": name,
            "impacts": [f"{name} impact on roads"],
            "thresholds": [f"{name} threshold"],
        }
        for name in ibf.IMPACTS
    ]
    subtype["colour_responses"] = [
        {"colour": colour, "response": f"{colour} response"} for colour in ibf.COLOURS
    ]
    if not complete:
        subtype["impact_levels"].pop()
        subtype["colour_responses"].pop(0)
    data.update(extra)
    return CapProfileDefinition.model_validate(data)


def test_a_profile_without_matrix_content_still_validates_and_approves() -> None:
    assert profiles.approval_errors(definition(True)) == []
    assert definition(True).matrix is None
    assert definition(True).subtypes[0].impact_levels == []


def test_matrix_content_must_be_complete_before_approval() -> None:
    assert profiles.approval_errors(with_matrix_content()) == []
    errors = profiles.approval_errors(with_matrix_content(complete=False))
    assert any("Severe impact" in e for e in errors)
    assert any("green" in e and "response" in e for e in errors)


def test_a_custom_grid_must_be_usable_and_entries_unique() -> None:
    assert with_matrix_content(matrix={"cells": CUSTOM_GRID}).matrix is not None
    bad = [row[:] for row in CUSTOM_GRID]
    bad[0][3] = "red"
    bad[1][3] = "green"
    with pytest.raises(ValidationError, match="milder"):
        with_matrix_content(matrix={"cells": bad})
    data = with_matrix_content().model_dump(mode="json")
    data["subtypes"][0]["impact_levels"].append(data["subtypes"][0]["impact_levels"][0])
    with pytest.raises(ValidationError):
        CapProfileDefinition.model_validate(data)


def user_with(*keys: str) -> User:
    role = Role(name=f"ROLE_{uuid.uuid4().hex[:6]}")
    role.permissions = [Permission(key=key) for key in keys]
    user = User(id=uuid.uuid4())
    user.roles = [role]
    return user


async def test_the_library_needs_its_own_permission(
    profile_session: AsyncSession,
) -> None:
    save = CapProfileSave(definition=definition())
    with pytest.raises(AuthorizationError):  # the older CAP settings key is not enough
        await profiles.save_version(
            profile_session, user_with("cap.settings.manage"), "ibf-flood", save
        )
    saved = await profiles.save_version(
        profile_session, user_with("cap.library.manage"), "ibf-flood", save
    )
    assert saved.version == 1


async def approved_library(
    session: AsyncSession, kind: str, data: CapProfileDefinition
) -> Any:
    author = await make_user(session, superuser=True)
    reviewer = await make_user(session, superuser=True)
    saved = await profiles.save_version(
        session, author, f"ibf-{kind}", CapProfileSave(definition=data)
    )
    return await profiles.approve(session, reviewer, saved.id)


async def test_without_a_library_the_colour_is_still_suggested(
    profile_session: AsyncSession,
) -> None:
    user = await make_user(profile_session, superuser=True)
    result = await ibf_suggest.suggest(
        profile_session, user, kind="flood", likelihood="High", impact="Severe"
    )
    assert result.colour.value == "red"
    assert result.meaning == "Take action"
    assert result.percent == 80
    assert result.awareness_level == "4; red; Extreme"
    assert result.available is False
    assert result.impacts == []
    assert result.response == ""
    assert result.library_key is None


async def test_an_approved_library_supplies_the_grid_and_the_starting_wording(
    profile_session: AsyncSession,
) -> None:
    user = await make_user(profile_session, superuser=True)
    data = with_matrix_content(
        matrix={"cells": CUSTOM_GRID},
    )
    raw = data.model_dump(mode="json")
    raw["subtypes"][0]["cell_texts"] = [
        {
            "likelihood": "High",
            "impact": "Severe",
            "impacts": ["Cell impact: bridges closed"],
            "response": "Cell response: evacuate low ground",
        }
    ]
    data = CapProfileDefinition.model_validate(raw)
    approved = await approved_library(profile_session, "flood", data)

    plain = await ibf_suggest.suggest(
        profile_session, user, kind="flood", likelihood="Very low", impact="Severe"
    )
    assert plain.colour.value == "green"  # the library's grid, not WMO's yellow
    assert plain.available is True
    assert plain.impacts == ["Severe impact on roads"]
    assert plain.thresholds == ["Severe threshold"]
    assert plain.response == "green response"
    assert plain.subtype == "Flash Flood"
    assert (plain.library_key, plain.library_version) == ("ibf-flood", approved.version)

    cell = await ibf_suggest.suggest(
        profile_session, user, kind="flood", likelihood="High", impact="Severe"
    )
    assert cell.colour.value == "red"
    assert cell.impacts == ["Cell impact: bridges closed"]
    assert cell.response == "Cell response: evacuate low ground"

    grid = await ibf_suggest.matrix(profile_session, user, "flood")
    assert [[c.value for c in row] for row in grid.cells] == CUSTOM_GRID
    assert grid.library_key == "ibf-flood"
    assert [level.percent for level in grid.likelihoods] == [10, 30, 60, 80]


async def test_a_draft_library_is_ignored(profile_session: AsyncSession) -> None:
    user = await make_user(profile_session, superuser=True)
    await profiles.save_version(
        profile_session,
        user,
        "ibf-flood",
        CapProfileSave(definition=with_matrix_content()),
    )
    result = await ibf_suggest.suggest(
        profile_session, user, kind="flood", likelihood="Low", impact="Minor"
    )
    assert result.available is False
    assert result.library_key is None


async def test_the_matrix_is_closed_to_users_without_a_reason_to_read_it(
    profile_session: AsyncSession,
) -> None:
    with pytest.raises(AuthorizationError):
        await ibf_suggest.matrix(profile_session, user_with(), "flood")


async def test_a_misspelt_subtype_is_not_found(profile_session: AsyncSession) -> None:
    user = await make_user(profile_session, superuser=True)
    await approved_library(profile_session, "tsunami", with_matrix_content())
    with pytest.raises(NotFoundError):
        await ibf_suggest.suggest(
            profile_session,
            user,
            kind="tsunami",
            likelihood="High",
            impact="Severe",
            subtype="Flsh Flood",
        )
