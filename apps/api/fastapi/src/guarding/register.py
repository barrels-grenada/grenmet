"""Security shifts (ADR-0067). Every key of the work is grant-only.

What guards do and report is confidential, so owners and administrators of the
organisation do not hold these keys through their role: a named role gives them. No API
key reaches the product.
"""

from src.domain_manifest import Domain, Mount, PermissionDef


def _key(key: str, what: str, *, grant_only: bool = True) -> PermissionDef:
    return PermissionDef(
        key,
        f"Security shifts: {what}",
        binding="organisation",
        entitlement="guarding",
        grant_only=grant_only,
    )


DOMAIN = Domain(
    name="guarding",
    mounts=(Mount("guarding.org", "src.guarding.router:router"),),
    schemas=("guarding",),
    model_modules=("src.guarding.models",),
    registrations=("src.guarding.audit",),
    account_closure=(
        "src.guarding.account_deletion:pause",
        "src.guarding.account_deletion:resume",
    ),
    account_deletion=("src.guarding.account_deletion:on_account_deleted",),
    permissions=(
        _key(
            "guarding.board.read", "see the shift, the posts, the rounds and handovers"
        ),
        _key("guarding.duties.write", "take a post and leave it"),
        _key("guarding.duties.assign", "place another person and take them off a post"),
        _key("guarding.people.read", "see who can be placed on a post"),
        _key("guarding.rounds.write", "walk a patrol round"),
        _key("guarding.reports.write", "write security reports and read your own"),
        _key("guarding.reports.read", "read all security reports"),
        _key("guarding.reports.link", "link a security report to an airport incident"),
        _key("guarding.reports.close", "close a security report"),
        _key("guarding.shifts.start", "start a shift"),
        _key("guarding.shifts.handover", "hand a shift over"),
        _key("guarding.shifts.accept", "accept a handover"),
        _key("guarding.setup.read", "see posts, patrols and records of every airport"),
        _key("guarding.setup.manage", "change posts, patrols and who works where"),
        _key("guarding.history.read", "read the change history"),
        _key("guarding.team.manage", "manage these roles", grant_only=False),
    ),
)
