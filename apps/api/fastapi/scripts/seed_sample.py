"""Load made-up sample data into a local or staging system. Production is refused.

The same set for local development and staging, one area at a time or all of them.
Today: ``weather``, ``people``, ``ops``, ``stores``, ``shop`` and
``bookings`` (see scripts/README.md).

Without ``--apply`` it only says what it would do. With ``--apply`` it adds what is
missing: a second run adds nothing twice, and nothing that is already there is changed
or deleted, except that the demo studio gets its payment link back when it was cleared. Everything is invented and marked SAMPLE; accounts are
``sample-*@example.com``, have no role and a random password that nobody knows.

Nothing leaves the system. The run stops with an error if a sample would queue mail, a
notification, a warning delivery or a WMO send (``sample_data/common.py``).

    # local, from apps/api/fastapi
    uv run --frozen --package fast-back python scripts/seed_sample.py
    uv run --frozen --package fast-back python scripts/seed_sample.py --apply

    # staging, inside the api container
    SAMPLE_SEED_ENABLED=true python scripts/seed_sample.py --apply --only weather

``--evening-file`` also adds one evening forecast from a private file, for a sample that
may not be in this public repository. It is marked SAMPLE like the rest.

Exit status: 0 done, 2 refused (nothing was written).
"""

import argparse
import asyncio
import json
import os
import sys
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy.ext.asyncio import AsyncSession

from scripts.sample_data import bookings, ops, people, shop, stores, weather
from scripts.sample_data.common import (
    Account,
    Database,
    SampleSeedRefusedError,
    SeedResult,
    check_allowed,
    check_sample_accounts,
    database_of,
    forbid_outgoing,
    one_run_at_a_time,
)
from src.config import settings
from src.database import async_session_factory


@dataclass(frozen=True)
class Area:
    plan: Callable[[], list[str]]
    seed: Callable[[AsyncSession, SeedResult], Awaitable[None]]
    #: The databases it writes to besides the main one.
    databases: Callable[[], list[Database | None]]
    #: Key and names of every account it uses, checked before any area writes.
    accounts: Sequence[Account] = ()
    #: Refuses the run, before any area writes, when a record is not the tool's own.
    check: Callable[[AsyncSession], Awaitable[None]] | None = None


#: In the order they are loaded. A new area is one module and one line here.
AREAS: dict[str, Area] = {
    "weather": Area(
        weather.plan, weather.seed, weather.databases, [weather.FORECASTER]
    ),
    "people": Area(
        people.plan, people.seed, people.databases, people.ACCOUNTS, people.check
    ),
    "ops": Area(ops.plan, ops.seed, ops.databases, ops.ACCOUNTS),
    "stores": Area(
        stores.plan, stores.seed, stores.databases, stores.ACCOUNTS, stores.check
    ),
    "shop": Area(shop.plan, shop.seed, shop.databases, [shop.SHOPKEEPER], shop.check),
    "bookings": Area(
        bookings.plan, bookings.seed, bookings.databases, (), bookings.check
    ),
}


async def run(*, apply: bool, only: Sequence[str], evening: str | None = None) -> int:
    chosen = {name: area for name, area in AREAS.items() if not only or name in only}
    databases = [
        Database(
            "main",
            settings.POSTGRES_SERVER,
            settings.POSTGRES_DB,
            settings.POSTGRES_PORT,
        ),
        *(d for area in chosen.values() for d in area.databases() if d is not None),
        *(d for d in weather.databases() if evening is not None and d is not None),
    ]
    check_allowed(settings.ENVIRONMENT, os.environ, databases)
    forecast = weather.read_evening(evening) if evening is not None else None
    if not apply:
        plan = {name: area.plan() for name, area in chosen.items()}
        if forecast is not None:
            plan["evening-file"] = [f"an evening forecast of {forecast['issuedAt']}"]
        sys.stdout.write(json.dumps({"dry_run": True, "would_add": plan}, indent=2))
        sys.stdout.write("\n")
        return 0
    done: dict[str, SeedResult] = {}
    async with async_session_factory() as session:
        forbid_outgoing(session)
        async with one_run_at_a_time(session):
            await check_sample_accounts(
                session,
                [account for area in chosen.values() for account in area.accounts],
            )
            for area in chosen.values():
                if area.check is not None:
                    await area.check(session)
            # First: the sample evening forecasts make way for it while it runs.
            if forecast is not None:
                done["evening-file"] = SeedResult()
                await weather.seed_evening(session, done["evening-file"], forecast)
            for name, area in chosen.items():
                done[name] = SeedResult()
                await area.seed(session, done[name])
    report = {name: asdict(result) for name, result in done.items()}
    sys.stdout.write(json.dumps({"dry_run": False, **report}, indent=2) + "\n")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--apply", action="store_true", help="write the sample rows")
    parser.add_argument(
        "--only",
        action="append",
        default=[],
        choices=sorted(AREAS),
        help="one area; repeat for more. Every area when left out",
    )
    parser.add_argument(
        "--evening-file",
        type=argparse.FileType("rb"),
        help="also add the evening forecast in this private JSON file ('-' reads it "
        "from standard input): field names and texts as in wxproducts/fields.json",
    )
    args = parser.parse_args()
    try:
        evening = (
            weather.decode_evening(args.evening_file.read())
            if args.evening_file
            else None
        )
        return asyncio.run(run(apply=args.apply, only=args.only, evening=evening))
    except SampleSeedRefusedError as error:
        sys.stderr.write(f"{error}\n")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
