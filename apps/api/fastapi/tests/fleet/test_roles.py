"""Who gets what: every role with its exact keys, plain labels, and who may give a role."""

from sqlalchemy import select

from src.auth.models import User
from src.fleet.register import DOMAIN
from src.organisations.models import Membership
from src.organisations.role_bundles import ROLE_BUNDLES
from tests.organisations.support import headers_for

from .support import World

# Somebody who adds a key to a role changes this list on purpose: a role never grows
# without anybody noticing that people who hold it can do more from then on.
ROLES = {
    "fleet-driver": {
        "fleet.defects.report",
        "fleet.keys.hand_over",
        "fleet.vehicles.check",
        "fleet.vehicles.read",
    },
    "fleet-keys-officer": {
        "fleet.keys.hand_over",
        "fleet.keys.read",
        "fleet.keys.report_lost",
        "fleet.keys.retire",
        "fleet.keys.sign_out",
        "fleet.keys.take_back",
        "fleet.keys.write",
    },
    "fleet-workshop": {
        "fleet.defects.order",
        "fleet.defects.read",
        "fleet.defects.repair",
        "fleet.vehicles.read",
    },
    "fleet-manager": {
        "fleet.defects.order",
        "fleet.defects.read",
        "fleet.defects.repair",
        "fleet.defects.report",
        "fleet.keys.hand_over",
        "fleet.keys.read",
        "fleet.keys.report_lost",
        "fleet.keys.retire",
        "fleet.keys.sign_out",
        "fleet.keys.take_back",
        "fleet.keys.write",
        "fleet.vehicles.block",
        "fleet.vehicles.check",
        "fleet.vehicles.read",
        "fleet.vehicles.release",
        "fleet.vehicles.retire",
        "fleet.vehicles.write",
    },
    "fleet-key-places": {"fleet.key_places.read"},
    "fleet-team": {"fleet.team.manage"},
}


def test_every_role_has_exactly_these_keys() -> None:
    found = {
        role: set(keys)
        for role, keys in ROLE_BUNDLES.items()
        if role.startswith("fleet-")
    }
    assert found == ROLES


def test_only_what_a_key_opens_is_given_by_name() -> None:
    by_name = {p.key for p in DOMAIN.permissions if p.grant_only}
    assert by_name == {"fleet.key_places.read"}
    # Every key of the module can be given: it stands in a role.
    assert {p.key for p in DOMAIN.permissions} == set().union(*ROLES.values())


def test_every_key_has_a_short_label() -> None:
    for permission in DOMAIN.permissions:
        label = permission.description
        assert label.startswith("Can "), permission.key
        assert len(label) <= 45, permission.key
        assert not label.endswith("."), permission.key


async def _give(w: World, giver: User, to: User, role: str) -> int:
    member = await w.db.scalar(
        select(Membership.id).where(
            Membership.organisation_id == w.org, Membership.user_id == to.id
        )
    )
    result = await w.client.post(
        f"/api/v1/organisations/org/members/{member}/grants",
        headers=headers_for(giver, w.org),
        json={"role_key": role},
    )
    return result.status_code


async def test_a_lead_gives_the_roles_they_hold_and_no_larger_one(w: World) -> None:
    lead = w.driver
    # A driver alone gives nobody anything.
    assert await _give(w, lead, w.manager, "fleet-driver") == 403
    await w.grant(lead, "team")
    assert await _give(w, lead, w.manager, "fleet-driver") == 201
    # Not a role with keys the lead does not hold, not the confidential one, not to
    # themselves.
    assert await _give(w, lead, w.manager, "fleet-keys-officer") == 403
    assert await _give(w, lead, w.manager, "fleet-key-places") == 403
    assert await _give(w, lead, lead, "fleet-workshop") == 403
