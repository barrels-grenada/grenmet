"""What the aviationmet module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef, WorkerJob

_ENTITLEMENT = "aviationmet"

PUBLISHER = "aviationmet"
#: Warning kind (``WarningKind`` value) to the event noun.
_NOUNS = {"aerodrome": "aerodrome_warning", "wind_shear": "wind_shear_warning"}
#: Step (a ``TransmissionAction`` value, or "expire" or "amend") to the past tense.
_STEPS = {
    "issue": "issued",
    "cancel": "cancelled",
    "expire": "expired",
    "amend": "amended",
}
#: Event name per (kind, step); ``events.py`` publishes by it.
EVENT_NAMES: dict[tuple[str, str], str] = {
    (kind, step): f"{PUBLISHER}.{noun}_{past}"
    for kind, noun in _NOUNS.items()
    for step, past in _STEPS.items()
}
EVENTS = tuple(
    EventDef(name, "src.aviationmet.events:WarningEvent")
    for name in EVENT_NAMES.values()
)

DOMAIN = Domain(
    name="aviationmet",
    mounts=(
        Mount("aviationmet.org", "src.aviationmet.router:router"),
        Mount("aviationmet.briefing_org", "src.aviationmet.briefing_router:router"),
        Mount("aviationmet.handover_org", "src.aviationmet.handover_router:router"),
        Mount("aviationmet.sent_org", "src.aviationmet.sent_router:router"),
    ),
    events=EVENTS,
    schemas=("aviationmet",),
    model_modules=("src.aviationmet.models",),
    registrations=(
        "src.aviationmet.audit",
        "src.aviationmet.approval_source",
        "src.aviationmet.warning_notices",
        "src.aviationmet.day_section",
        # Issued TAFs for forecast_verification (#4102).
        "src.aviationmet.verification_source",
    ),
    # Issued warnings past their validity leave "issued" (every five minutes).
    jobs=(
        WorkerJob(
            "src.aviationmet.jobs:expire_warnings",
            cron={"minute": set(range(0, 60, 5))},
        ),
        # Who signed a shift handover or removed words from one, removed two years later (daily).
        WorkerJob(
            "src.aviationmet.jobs:remove_handover_names",
            cron={"hour": {5}, "minute": {50}},
        ),
        # Which of our reports the public aviation weather site shows (every ten minutes).
        WorkerJob(
            "src.aviationmet.jobs:look_for_reports",
            cron={"minute": {6, 16, 26, 36, 46, 56}, "timeout": 60},
        ),
        # Plain-language summaries queued by the public route; a no-op while off.
        WorkerJob(
            "src.aviationmet.jobs:generate_summaries",
            cron={
                "second": {5, 20, 35, 50},
                "timeout": 150,
                "run_at_startup": False,
            },
        ),
    ),
    permissions=(
        PermissionDef(
            "aviationmet.warnings.read",
            "Aviation met: read aerodrome and wind-shear warnings and their transmission log",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.warnings.write",
            "Aviation met: draft and edit warnings",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.warnings.check",
            "Aviation met: check a draft warning (another person's when the organisation requires a second person)",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.warnings.issue",
            "Aviation met: issue checked warnings",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.warnings.cancel",
            "Aviation met: cancel issued warnings",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.warnings.amend",
            "Aviation met: start an amendment of an issued warning (a new draft that supersedes it)",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.tafs.read",
            "Aviation met: read TAFs and their archive",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.tafs.write",
            "Aviation met: draft, edit and discard TAFs",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.tafs.check",
            "Aviation met: check a draft TAF (another person's when the organisation requires a second person)",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.tafs.issue",
            "Aviation met: issue checked TAFs",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.tafs.amend",
            "Aviation met: start an amendment (AMD) of an issued TAF",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.tafs.cancel",
            "Aviation met: cancel (CNL) an issued TAF",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.briefings.read",
            "Aviation met: read the aviation briefing record",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.briefings.write",
            "Aviation met: record an aviation briefing",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.sigmet_log.read",
            "Aviation met: read the SIGMET coordination log",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.sigmet_log.write",
            "Aviation met: log a SIGMET coordination step",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.handovers.read",
            "Aviation met: read the Met Office shift handovers",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.handovers.write",
            "Aviation met: write and correct a Met Office shift handover",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.handovers.accept",
            "Aviation met: take over a Met Office shift by accepting its handover",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.sent_reports.record",
            "Aviation met: record that a METAR, SPECI or TAF was sent",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.handovers.remove",
            "Aviation met: remove a person's details from a Met Office shift handover",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.settings.manage",
            "Aviation met: change the second-person rule, when routine TAFs go out and what each shift owes",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
        PermissionDef(
            "aviationmet.team.manage",
            "Give organisation members aviation met roles you hold yourself",
            binding="organisation",
            entitlement=_ENTITLEMENT,
        ),
    ),
)
