"""Two-step sign-in follows each key's declared risk (ADR-0080, slice S1)."""

from __future__ import annotations

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import permissions
from src.auth.permissions import DECLARED_PERMISSIONS, TWO_STEP_PERMISSION_KEYS
from src.auth.privileged_mfa import PRIVILEGED_PERMISSION_KEYS
from src.organisations import grants, role_bundles
from src.organisations.models import Membership, MembershipRole
from tests.factories import make_user
from tests.organisations.support import make_org

# The list privileged_mfa.py named by hand before S1. Raising another key's risk is
# a behaviour change (it makes its holders use two-step sign-in): it belongs to
# slice S6, with its own review, and updates this list on purpose.
TWO_STEP_KEYS = {
    "janitorial.scope.manage",  # elevated for #2926 (the organisation link)
    "janitorial.visit_photos.open",  # elevated: opens cleaners' visit photos
    "user.manage",
    "cap.alert.approve",
    "cap.alert.review",
    "cap.alert.publish",
    "cap.alert.cancel",
    "cap.alert.expire",
    "cap.alert.publish_emergency",
    "cap.library.manage",
    "cap.library.approve",
    "app.barrels-admin.access",
    "user.date_of_birth.read",  # privileged for #3425 (ADR-0085 s8)
    "user.date_of_birth.override",
    "webhooks.admin.read",  # elevated for #3424 (was superuser-only)
    "webhooks.admin.disable",
    "hr.organisations.create",  # elevated for #3424 (was superuser-only)
    "hr.organisations.update",
    "hr.workflows.read",
    "hr.workflows.manage",
    "contacts.admin.read",  # elevated for #3424 (was superuser-only)
    "events.organisers.approve",  # elevated for #3424 (was superuser-only)
    "app_waitlists.app_open.send",
    "payments.admin.read",  # elevated for #3424 B5 (was superuser-only)
    "payments.payouts.create",
    # Split from user.manage for #3424 D2, copying its risk (no requirement drops).
    "user.accounts.create",
    "user.accounts.deactivate",
    "user.roles.assign",
    "user.sign_in_setup.issue",
    "hr.departments.manage",
    # Admin console control plane, were superuser-only (#3424 B4).
    "organisations.platform.read",
    "organisations.platform.manage",
    "organisations.people_report.read",
    "organisations.sites.manage",
    "organisations.api_keys.read",
    "organisations.api_keys.revoke",
    "organisations.join_requests.decide",
    "organisations.push_agents.pair",
    "organisations.push_agents.read",
    "organisations.push_agents.revoke",
    # Role definition writes, were superuser-only (#3424 B3).
    "auth.roles.create",
    "auth.roles.update",
    "auth.roles.delete",
    "auth.permissions.create",
    "auth.access_reviews.decide",
    # Access governance reads, were superuser-only (#3424 slice 3).
    "auth.access_reviews.read",
    "auth.role_definitions.read",
    "auth.role_holders.read",
    "auth.role_assignments.read",
    "auth.permissions.read",
    "operations.test_email.send",  # was superuser-only (#3424 slice 4)
    # Account onboarding, were superuser-only (#3424 slice 2).
    "user.onboarding_accounts.create",
    "user.onboarding.read",
    "user.activation.revoke",
    "user.verification.resend",
    "cms.access.assign",
    "wxproducts.access.manage",  # was superuser-only (#3424 B2)
    "cap.delivery.retry",  # elevated for #907 (retry a failed CAP channel)
}


def test_the_two_step_list_derived_from_risk_is_the_keys_it_replaced_plus_janitorial_scope() -> (
    None
):
    assert set(TWO_STEP_PERMISSION_KEYS) == TWO_STEP_KEYS
    assert len(TWO_STEP_PERMISSION_KEYS) == len(TWO_STEP_KEYS)
    assert set(PRIVILEGED_PERMISSION_KEYS) == TWO_STEP_KEYS


def test_risk_is_declared_in_the_manifests_not_in_auth() -> None:
    risky = {p.key: p.risk for p in DECLARED_PERMISSIONS if p.risk != "standard"}
    assert risky == {
        "user.manage": "privileged",
        "organisations.platform.read": "elevated",
        "organisations.platform.manage": "elevated",
        "organisations.people_report.read": "elevated",
        "organisations.sites.manage": "elevated",
        "organisations.api_keys.read": "elevated",
        "organisations.api_keys.revoke": "elevated",
        "organisations.join_requests.decide": "elevated",
        "organisations.push_agents.pair": "elevated",
        "organisations.push_agents.read": "elevated",
        "organisations.push_agents.revoke": "elevated",
        "auth.roles.create": "elevated",
        "auth.roles.update": "elevated",
        "auth.roles.delete": "elevated",
        "auth.permissions.create": "elevated",
        "auth.access_reviews.decide": "elevated",
        "auth.access_reviews.read": "elevated",
        "auth.role_definitions.read": "elevated",
        "auth.role_holders.read": "elevated",
        "auth.role_assignments.read": "elevated",
        "auth.permissions.read": "elevated",
        "operations.test_email.send": "elevated",
        "user.onboarding_accounts.create": "elevated",
        "user.onboarding.read": "elevated",
        "user.activation.revoke": "elevated",
        "user.verification.resend": "elevated",
        "cms.access.assign": "elevated",
        "wxproducts.access.manage": "elevated",
        "app.barrels-admin.access": "privileged",
        "cap.alert.approve": "elevated",
        "cap.alert.review": "elevated",
        "cap.alert.publish": "elevated",
        "cap.alert.cancel": "elevated",
        "cap.alert.expire": "elevated",
        "cap.alert.publish_emergency": "elevated",
        "cap.library.manage": "elevated",
        "cap.library.approve": "elevated",
        "janitorial.scope.manage": "elevated",
        "janitorial.visit_photos.open": "elevated",
        "user.date_of_birth.read": "privileged",
        "user.date_of_birth.override": "privileged",
        "webhooks.admin.read": "elevated",
        "webhooks.admin.disable": "elevated",
        "hr.organisations.create": "elevated",
        "hr.organisations.update": "elevated",
        "hr.workflows.read": "elevated",
        "hr.workflows.manage": "elevated",
        "contacts.admin.read": "elevated",
        "events.organisers.approve": "elevated",
        "app_waitlists.app_open.send": "elevated",
        "payments.admin.read": "elevated",
        "payments.payouts.create": "elevated",
        "user.accounts.create": "privileged",
        "user.accounts.deactivate": "privileged",
        "user.roles.assign": "privileged",
        "user.sign_in_setup.issue": "privileged",
        "hr.departments.manage": "privileged",
        "cap.delivery.retry": "elevated",
    }


def test_grant_only_keys_are_organisation_keys_and_staff_reads_audited() -> None:
    """Only the organisation resolver reads ``grant_only``, and an owner needs the
    team key implicitly to give the first role."""
    assert not [
        p.key
        for p in DECLARED_PERMISSIONS
        if p.grant_only
        and (p.binding != "organisation" or p.key.endswith(".team.manage"))
    ]
    assert [p.key for p in DECLARED_PERMISSIONS if p.audit_reads] == ["hr.staff.read"]


def test_a_risky_key_is_never_organisation_bound() -> None:
    """``is_privileged`` reads global roles; an organisation key would never be seen."""
    organisation_bound = permissions.ORGANISATION_BOUND_KEYS
    assert not set(TWO_STEP_PERMISSION_KEYS) & organisation_bound


async def test_the_resolver_ignores_a_key_outside_the_active_catalogue(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = await make_user(db_async)
    org = await make_org(
        db_async, "A", members=((owner, MembershipRole.OWNER),), apps=("events",)
    )
    membership = (
        await db_async.execute(
            select(Membership).where(
                Membership.organisation_id == org.id, Membership.user_id == owner.id
            )
        )
    ).scalar_one()
    held = await grants.effective_keys(db_async, membership=membership)
    assert "events.door.scan" in held

    without = grants.ALL_PERMISSION_KEYS - {"events.door.scan"}
    monkeypatch.setattr(grants, "ALL_PERMISSION_KEYS", without)
    narrowed = await grants.effective_keys(db_async, membership=membership)
    assert narrowed == held - {"events.door.scan"}


def test_the_entitlement_comes_from_the_manifest() -> None:
    assert role_bundles.product_of_key("events.door.scan") == "events"
    assert role_bundles.product_of_key("unknown.key.here") == "unknown"
