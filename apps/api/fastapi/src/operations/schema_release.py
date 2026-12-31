"""This release's migration lineage: record it after migrating, and test it.

``scripts/prestart.sh`` calls ``python -m src.operations.schema_release ahead`` first:
when a newer release has already migrated the database (a rollback, or the old
image restarting during a deploy) it exits 0 and prestart skips
``alembic upgrade head``, which would fail on the unknown revision. Otherwise
prestart migrates and then calls ``record``, which writes this release's heads
(replacing the previous release's), adds every revision it ships to the
append-only known set, and adds the expand revision of every contract migration
to the append-only floor, in one transaction. ``/utils/ready/`` in an older
image applies the same rule (``is_ahead``) to stay in rotation.

For the other databases, ``ahead-others`` lists compatible histories to skip.
``record-other NAME`` saves one history's record on main, right after its own
upgrade and only at this image's own heads.
"""

import logging
import sys
from collections.abc import Iterable
from functools import lru_cache

from alembic.script import ScriptDirectory
from sqlalchemy import Connection, create_engine, text

from src import db_timeouts
from src.config import settings
from src.operations import histories

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _migration_heads() -> frozenset[str]:
    return histories.MAIN.heads()


@lru_cache(maxsize=1)
def _known_revisions() -> frozenset[str]:
    """Every revision this release ships, heads and ancestors."""
    return histories.MAIN.known()


LINEAGE_TABLES = (
    "public.schema_release_head",
    "public.schema_known_revision",
    "public.schema_contract_floor",
)


def contract_floor(directory: ScriptDirectory | None = None) -> frozenset[str]:
    """The expand revisions named by this release's contract migrations."""
    floors = set()
    for script in (directory or histories.MAIN.directory).walk_revisions():
        marker = getattr(script.module, "CONTRACT", None)
        if isinstance(marker, dict) and isinstance(marker.get("expand_revision"), str):
            floors.add(marker["expand_revision"])
    return frozenset(floors)


def is_ahead(
    *,
    current: frozenset[str],
    recorded_heads: frozenset[str],
    known_heads: int,
    floors: Iterable[str],
    recorded_known: bool,
    image_heads: frozenset[str] | None = None,
    image_known: frozenset[str] | None = None,
) -> bool:
    """The rule shared by prestart and readiness.

    A newer release finished migrating (the database's revisions equal its
    recorded heads), its record is complete (each recorded head is also a known
    revision, written in the same transaction), it holds a revision that this image
    does not ship, it descends from this image (all of this image's heads are known
    revisions), and this image is not older than any contract's expand step (it
    knows every floor revision)."""
    if not recorded_heads or recorded_heads != current or not recorded_known:
        return False
    if image_heads is None:
        image_heads = _migration_heads()
    if image_known is None:
        image_known = _known_revisions()
    # At this image's heads, or behind them: a database restored to an older revision
    # that an older release then recorded. Known revisions stay in the record, so only
    # this tells it from a newer release's, and it must migrate.
    if current <= image_known:
        return False
    if known_heads != len(image_heads):
        return False
    return set(floors) <= image_known


def _lineage_present(connection: Connection) -> bool:
    checks = " AND ".join(f"to_regclass('{t}') IS NOT NULL" for t in LINEAGE_TABLES)
    return bool(connection.execute(text(f"SELECT {checks}")).scalar())


def ahead(connection: Connection) -> bool:
    """Whether a newer, compatible release has already migrated this database."""
    if not _lineage_present(connection):
        return False
    current = frozenset(
        connection.execute(
            text("SELECT version_num FROM public.alembic_version")
        ).scalars()
    )
    recorded = frozenset(
        connection.execute(
            text("SELECT revision FROM public.schema_release_head")
        ).scalars()
    )
    known = connection.execute(
        text(
            "SELECT count(*) FROM public.schema_known_revision "
            "WHERE revision = ANY(:heads)"
        ),
        {"heads": sorted(_migration_heads())},
    ).scalar()
    recorded_known = connection.execute(
        text(
            "SELECT count(*) FROM public.schema_known_revision "
            "WHERE revision = ANY(:heads)"
        ),
        {"heads": sorted(recorded)},
    ).scalar()
    floors = connection.execute(
        text("SELECT revision FROM public.schema_contract_floor")
    ).scalars()
    return is_ahead(
        current=current,
        recorded_heads=recorded,
        known_heads=int(known or 0),
        floors=list(floors),
        recorded_known=int(recorded_known or 0) == len(recorded),
    )


def record(connection: Connection) -> None:
    """Write this release's heads, revisions and contract floor; the caller commits."""
    connection.execute(text("DELETE FROM public.schema_release_head"))
    for head in sorted(_migration_heads()):
        connection.execute(
            text("INSERT INTO public.schema_release_head (revision) VALUES (:r)"),
            {"r": head},
        )
    known = text(
        "INSERT INTO public.schema_known_revision (revision) VALUES (:r) "
        "ON CONFLICT (revision) DO NOTHING"
    )
    for revision in sorted(_known_revisions()):
        connection.execute(known, {"r": revision})
    floor = text(
        "INSERT INTO public.schema_contract_floor (revision) VALUES (:r) "
        "ON CONFLICT (revision) DO NOTHING"
    )
    for revision in sorted(contract_floor()):
        connection.execute(floor, {"r": revision})


def history_ahead(
    connection: Connection, history: histories.History, current: frozenset[str]
) -> bool:
    """Read the named history's record from main, even before main migrates."""
    if not connection.execute(
        text("SELECT to_regclass(:name) IS NOT NULL"),
        {"name": "public.schema_history_release"},
    ).scalar():
        return False
    rows = connection.execute(
        text(
            "SELECT revision, is_head, is_floor FROM public.schema_history_release "
            "WHERE history = :history"
        ),
        {"history": history.name},
    )
    known: set[str] = set()
    heads: set[str] = set()
    floors: set[str] = set()
    for revision, is_head, is_floor in rows:
        known.add(revision)
        if is_head:
            heads.add(revision)
        if is_floor:
            floors.add(revision)
    image_heads = history.heads()
    return is_ahead(
        current=current,
        recorded_heads=frozenset(heads),
        known_heads=len(image_heads & known),
        floors=floors,
        recorded_known=True,  # A head is a flag on a known revision.
        image_heads=image_heads,
        image_known=history.known(),
    )


def record_other(connection: Connection, name: str) -> None:
    """Record one history, only at this image's heads; the caller commits."""
    history = {h.name: h for h in histories.OTHERS}[name]
    heads = history.heads()
    if histories.revisions_of(history) != heads:
        logger.warning("%s is not at this release's revisions: not recorded", name)
        return
    floors = contract_floor(history.directory)
    connection.execute(
        text(
            "UPDATE public.schema_history_release SET is_head = false "
            "WHERE history = :history AND is_head"
        ),
        {"history": name},
    )
    upsert = text(
        "INSERT INTO public.schema_history_release AS existing "
        "(history, revision, is_head, is_floor) VALUES (:history, :revision, :head, :floor) "
        "ON CONFLICT (history, revision) DO UPDATE SET is_head = EXCLUDED.is_head, "
        "is_floor = existing.is_floor OR EXCLUDED.is_floor"
    )
    connection.execute(
        upsert,
        [
            {
                "history": name,
                "revision": revision,
                "head": revision in heads,
                "floor": revision in floors,
            }
            for revision in sorted(history.known())
        ],
    )


def main(argv: list[str]) -> int:
    command = argv[1] if len(argv) > 1 else "record"
    engine = create_engine(
        str(settings.SQLALCHEMY_DATABASE_URI),
        connect_args=db_timeouts.sync_connect_args("script"),
    )
    try:
        if command == "ahead":
            with engine.connect() as connection:
                result = ahead(connection)
            logger.info(
                "Database schema is %s",
                "ahead of this release" if result else "not ahead",
            )
            return 0 if result else 1
        if command == "ahead-others":
            with engine.connect() as connection:
                names = [
                    history.name
                    for history, current in histories.other_revisions()
                    if history_ahead(connection, history, current)
                ]
            sys.stdout.write(" ".join(names) + "\n")
            return 0
        with engine.begin() as connection:
            if command == "record-other":
                record_other(connection, argv[2])
                return 0
            record(connection)
        logger.info("Recorded the release's migration lineage")
        return 0
    finally:
        engine.dispose()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    sys.exit(main(sys.argv))
