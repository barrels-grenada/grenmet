"""What the requests domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob


def _key(key: str, what: str, *, grant_only: bool = False) -> PermissionDef:
    return PermissionDef(
        key,
        f"Requests: {what}",
        binding="organisation",
        entitlement="requests",
        grant_only=grant_only,
    )


DOMAIN = Domain(
    name="requests",
    mounts=(Mount("requests.requests", "src.requests.router:router"),),
    schemas=("requests",),
    model_modules=("src.requests.models",),
    registrations=("src.requests.audit", "src.requests.notifications"),
    jobs=(
        # 04:20 UTC, after the platform's own retention purge.
        WorkerJob(
            "src.requests.jobs:remove_expired_request_contacts",
            cron={"hour": {4}, "minute": {20}},
        ),
    ),
    # A sender with an account: their requests go with it.
    account_deletion=("src.requests.privacy:on_account_deleted",),
    # Organisation keys, one per action (ADR-0067). No API key reaches requests.
    permissions=(
        _key(
            "requests.requests.read",
            "read the inbox except separately protected requests",
        ),
        _key("requests.assistance.read", "also see passenger assistance requests"),
        _key(
            "requests.footage.read", "also see camera footage requests", grant_only=True
        ),
        _key("requests.requests.progress", "start a request or ask the sender"),
        _key("requests.requests.assign", "assign a request to a person or team"),
        _key("requests.requests.complete", "complete a request with an answer"),
        _key("requests.requests.decline", "decline a request with a reason"),
        _key("requests.requests.approve", "decide on requests that need approval"),
        _key("requests.requests.reopen", "reopen a closed request"),
        _key("requests.notes.write", "write internal notes"),
        _key("requests.found_items.read", "read found items"),
        _key("requests.found_items.write", "record and edit found items"),
        _key("requests.found_items.match", "match a found item to a request"),
        _key("requests.found_items.release", "hand a found item over"),
        _key("requests.found_items.dispose", "dispose of a found item"),
        _key("requests.settings.read", "read the forms, teams and retention period"),
        _key("requests.settings.manage", "open forms, set teams and retention"),
        # One sender's data: nobody holds these through being owner or admin.
        _key(
            "requests.people.export",
            "export what is held about one sender",
            grant_only=True,
        ),
        _key(
            "requests.people.erase",
            "erase one sender's details (irreversible)",
            grant_only=True,
        ),
        _key("requests.team.manage", "give members requests roles you hold yourself"),
    ),
)
