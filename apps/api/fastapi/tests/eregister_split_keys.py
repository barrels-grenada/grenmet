"""The eRegister key split table (#3424, B3-B5), shared by its tests.

Holders of any key a new key was split from gain it (migration
``eregistersplits20261212``), so nobody gains or loses access on deploy.
"""

# new key -> keys it was split from (holders of any of them gain it)
SPLIT_FROM: dict[str, tuple[str, ...]] = {
    # B3: QC-only actions
    "eregister.bufr.override": ("eregister.qc",),
    "eregister.stations.manage": ("eregister.qc",),
    # B4: accept/reject/reopen/review/correct admitted any register key
    "eregister.observations.accept": (
        "eregister.observe",
        "eregister.qc",
        "eregister.send",
    ),
    "eregister.observations.reject": (
        "eregister.observe",
        "eregister.qc",
        "eregister.send",
    ),
    "eregister.observations.reopen": (
        "eregister.observe",
        "eregister.qc",
        "eregister.send",
    ),
    "eregister.observations.review": (
        "eregister.observe",
        "eregister.qc",
        "eregister.send",
    ),
    "eregister.observations.correct": (
        "eregister.observe",
        "eregister.qc",
        "eregister.send",
    ),
    # B5: the send key's two hand sends
    "eregister.observations.email": ("eregister.send",),
    "eregister.observations.publish": ("eregister.send",),
}


def keys_after_split(*held: str) -> tuple[str, ...]:
    """The keys a role holding ``held`` has once the split migration ran."""
    gained = [new for new, sources in SPLIT_FROM.items() if set(sources) & set(held)]
    return tuple(dict.fromkeys((*held, *gained)))
