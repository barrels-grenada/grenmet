"""Rehearse one full UTC day of station 78958 on staging, before the parallel run (#3041).

Records and approves 24 made-up hours for a past UTC day through the staging API, as an
observer does, and then does the runbook's daily checks 1 to 3 and the export of check 5
(``docs/operations/eregister-78958-parallel-run-runbook.md``, section 3). Every check is
one line that starts with PASS or FAIL.

    uv run --frozen --package fast-back python scripts/rehearse_observation_day.py --day 2026-12-29

It only talks to the staging API: the address is fixed here and is not an option. The
switch holder confirms sending stayed off from before the chosen day and keeps it off
through the rehearsal. Before it writes, the script checks the current off state,
24 delivery hours classified as sending_off, and an empty day. Delivery figures alone
cannot establish continuous switch history. The script never switches sending, sends
or deletes: the hours stay in staging's register, so each rehearsal needs its own day.

The account comes from the environment only: ``REHEARSAL_EMAIL``, ``REHEARSAL_PASSWORD``
and, when the account signs in with a code, ``REHEARSAL_CODE``. It needs the roles
``eregister-observer`` and ``gms-lead`` on staging.

Exit status: 0 every check passed, 1 a check failed or the run stopped part way, 2 it
refused to start and recorded nothing.

The switch is read just before each approval. If somebody turns sending on between the two
calls, that one hour can still be queued: nothing here can close that gap, so check 3 looks
for it, and a run that stops says to look.
"""

import argparse
import asyncio
import os
import sys
from collections.abc import Callable, Mapping
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final

import httpx

STAGING: Final = "https://api.staging.barrels.gd"
API: Final = "/api/v1"
REGISTER: Final = f"{API}/eregister"
STATION: Final = "78958"
HOURS: Final = range(24)
#: The missing-hours page and a recovery look back this far (``missing_hours.MAX_DAYS``).
MAX_AGE_DAYS: Final = 31
#: The register takes a new hour of before this day only while it is younger than a week
#: (``observation_date.DAILY_FROM`` and ``OLD_AFTER``).
DAILY_FROM: Final = date(2027, 1, 1)
OLD_AFTER: Final = timedelta(days=7)
#: The deliveries page counts an hour only after this (``deliveries.ON_TIME_MINUTES``).
LAST_HOUR_COUNTS_AFTER: Final = timedelta(days=1, minutes=30)
NOTE: Final = "Rehearsal on staging: made-up values."
TIMEOUT_SECONDS: Final = 30
USER_AGENT: Final = "Barrels-Rehearsal/1"

Say = Callable[[str], None]


class Refused(Exception):
    """The rehearsal may not start. No hour was recorded."""


class Stopped(Exception):
    """The rehearsal cannot go on. Hours already recorded stay in the register."""


def made_up_hour(day: date, hour: int) -> dict[str, str]:
    """One possible hour in the coded groups. Each hour has its own air temperature."""
    return {
        "report_type": "AAXX",
        "day": f"{day.day:02d}",
        "time_utc": f"{hour:02d}",
        "wind_indicator": "4",
        "station_id": STATION,
        "precip_indicator": "4",
        "station_wx_indicator": "2",
        "cloud_base": "5",
        "visibility": "68",
        "total_cloud": "3",
        "wind_dir": "07",
        "wind_speed": f"{10 + hour % 6:02d}",
        "air_temp": f"0{250 + hour}",
        "dew_point": "0210",
        "barometer_reading": f"{1012 + (hour % 4) / 10:.1f}",
        "low_cloud_amount": "3",
        "low_cloud_type": "1",
        "mid_cloud_type": "0",
        "high_cloud_type": "0",
        "notes": NOTE,
    }


def start_of(day: date) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=UTC)


def check_day(day: date, now: datetime) -> None:
    today = now.astimezone(UTC).date()
    if day >= today:
        raise Refused(f"{day} has not ended in UTC. Choose a past day.")
    if now < start_of(day) + LAST_HOUR_COUNTS_AFTER:
        raise Refused(f"The last hour of {day} counts from 00:30 UTC. Wait until then.")
    if day < today - timedelta(days=MAX_AGE_DAYS - 1):
        raise Refused(f"{day} is too old: choose one of the last {MAX_AGE_DAYS} days.")
    if day < DAILY_FROM and start_of(day) <= now - OLD_AFTER:
        raise Refused(
            f"{day} is too old: the register takes new hours of before "
            f"{DAILY_FROM:%-d %B %Y} only while they are less than "
            f"{OLD_AFTER.days} days old. Choose a later day."
        )


def credentials(environ: Mapping[str, str]) -> dict[str, str]:
    names = {"email": "REHEARSAL_EMAIL", "password": "REHEARSAL_PASSWORD"}
    missing = [name for name in names.values() if not environ.get(name)]
    if missing:
        raise Refused(f"Set {' and '.join(missing)} in the environment.")
    found = {field: environ[name] for field, name in names.items()}
    if environ.get("REHEARSAL_CODE"):
        found["totp_code"] = environ["REHEARSAL_CODE"]
    return found


def _reason(response: httpx.Response) -> str:
    """Why the API refused, in its own words when it gives a sentence."""
    try:
        detail = response.json().get("detail")
    except ValueError, AttributeError:
        detail = None
    if isinstance(detail, dict):
        detail = detail.get("message")
    return f"{response.status_code}" + (
        f", {detail}" if isinstance(detail, str) else ""
    )


class Rehearsal:
    """The calls of one run. ``client`` must point at the staging API."""

    def __init__(self, client: httpx.AsyncClient, day: date) -> None:
        if str(client.base_url).rstrip("/") != STAGING or client.follow_redirects:
            raise Refused(f"This command only talks to {STAGING}.")
        self.client = client
        self.day = day
        self.start = start_of(day)
        self.end = self.start + timedelta(days=1)
        self.saved: dict[datetime, tuple[str, dict[str, str]]] = {}
        #: A save was tried. Its answer can be lost, so ``saved`` alone is no proof.
        self.writing = False

    async def call(self, method: str, path: str, **options: Any) -> Any:
        try:
            response = await self.client.request(method, path, **options)
        except httpx.HTTPError as error:
            raise Stopped(f"No answer from {path}: {type(error).__name__}.") from error
        if not response.is_success:
            raise Stopped(f"{method} {path} answered {_reason(response)}.")
        try:
            return response.json()
        except ValueError as error:
            raise Stopped(f"{path} did not answer with JSON.") from error

    async def sending_is_off(self) -> bool:
        """Only an explicit ``false`` counts as off."""
        found = await self.call("GET", f"{REGISTER}/stations/{STATION}/settings")
        return found.get("sends_enabled") is False

    async def deliveries(self) -> dict[str, Any]:
        # One day more than needed: the server counts back from its own clock, which can
        # already be past midnight when this one is not.
        days = (datetime.now(UTC).date() - self.day).days + 2
        found = await self.call(
            "GET",
            f"{REGISTER}/wmo-deliveries",
            params={"station_id": STATION, "days": days},
        )
        return next((d for d in found["days"] if d["day"] == str(self.day)), {})

    async def missing_hours(self) -> dict[datetime, dict[str, Any]]:
        day = str(self.day)
        found = await self.call(
            "GET",
            f"{REGISTER}/org/missing-hours",
            params={"station_id": STATION, "start": day, "end": day},
        )
        hours: list[dict[str, Any]] = found["hours"]
        if len(hours) != len(HOURS):
            raise Stopped(f"the page lists {len(hours)} hours")
        try:
            by_hour = {datetime.fromisoformat(row["hour"]): row for row in hours}
        except (KeyError, TypeError, ValueError) as error:
            raise Stopped("the page lists an invalid hour") from error
        expected = {self.start + timedelta(hours=hour) for hour in HOURS}
        if by_hour.keys() != expected:
            raise Stopped("the page does not list each UTC hour of the chosen day once")
        return by_hour

    async def export(self) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = await self.call(
            "GET",
            f"{REGISTER}/export",
            params={
                "station_id": STATION,
                "format": "json",
                "start": self.start.isoformat(),
                "end": self.end.isoformat(),
            },
        )
        return rows

    async def refuse_unless_ready(self) -> None:
        """Every guard, before the first write. Reads everything the checks read later,
        so an account without a role is refused here and not after 24 hours are saved."""
        if not await self.sending_is_off():
            raise Refused(f"Sending is on for {STATION}. Turn it off on staging first.")
        held = await self.call(
            "GET",
            f"{REGISTER}/observations",
            params={
                "station_id": STATION,
                "observed_from": self.start.isoformat(),
                "observed_to": self.end.isoformat(),
                "limit": 1,
            },
        )
        if held["total"] != 0:
            raise Refused(
                f"{self.day} already holds {held['total']} hour(s). Choose another day."
            )
        if (await self.deliveries()).get("sending_off") != len(HOURS):
            raise Refused(
                f"The delivery figures for {self.day} do not show 24 sending_off hours, "
                "so check 3 could not pass. Choose a day when sending stayed off."
            )
        await self.missing_hours()
        if await self.export():
            raise Refused(f"The export of {self.day} is not empty. Choose another day.")

    async def record_and_approve(self) -> None:
        for hour in HOURS:
            at = self.start + timedelta(hours=hour)
            body = made_up_hour(self.day, hour)
            self.writing = True
            saved = await self.call(
                "POST",
                f"{REGISTER}/observations",
                json={
                    "station_id": STATION,
                    "kind": "SYNOP",
                    "observed_at": at.isoformat(),
                    "body": body,
                },
            )
            self.saved[at] = (saved["id"], body)
            # Read again each time: an approval queues a send once sending is on.
            if not await self.sending_is_off():
                raise Stopped("Sending was turned on during the rehearsal.")
            path = f"{REGISTER}/observations/{saved['id']}/accept"
            approved = await self.call("POST", path)
            if approved["state"] != "accepted":
                raise Stopped(f"{at:%H} UTC is {approved['state']} after approval.")

    async def check_switch(self) -> list[str]:
        return [] if await self.sending_is_off() else ["sending is on"]

    async def check_hours(self) -> list[str]:
        hours = await self.missing_hours()
        return [
            f"{at.astimezone(UTC):%H} UTC is {hour['status']} ({hour['observation_state']})"
            for at, hour in hours.items()
            if (hour["status"], hour["observation_state"]) != ("recorded", "accepted")
        ]

    async def check_nothing_sent(self) -> list[str]:
        day = await self.deliveries()
        wanted = {"sending_off": len(HOURS), "on_time": 0, "late": 0, "missing": 0}
        wrong = [
            f"the deliveries page counts {day.get(name)} as {name.replace('_', ' ')}"
            for name, count in wanted.items()
            if day.get(name) != count
        ]
        for at, (identifier, _body) in self.saved.items():
            path = f"{REGISTER}/observations/{identifier}/sends"
            for send in (await self.call("GET", path))["sends"]:
                wrong.append(
                    f"{at:%H} UTC has a {send['target']} send, {send['status']}"
                )
        return wrong

    async def check_export(self) -> list[str]:
        rows = await self.export()
        wrong = (
            [] if len(rows) == len(HOURS) else [f"the export holds {len(rows)} hours"]
        )
        found = {row["id"]: row for row in rows}
        for at, (identifier, body) in self.saved.items():
            row = found.get(identifier)
            if row is None or datetime.fromisoformat(row["observed_at"]) != at:
                wrong.append(f"{at:%H} UTC is not in the export at its own time")
                continue
            if (row.get("station_id"), row.get("kind"), row.get("state")) != (
                STATION,
                "SYNOP",
                "accepted",
            ):
                wrong.append(
                    f"{at:%H} UTC is not an accepted SYNOP for station {STATION}"
                )
                continue
            wrong += [
                f"{at:%H} UTC {name} is {row['fields'].get(name)}, recorded {value}"
                for name, value in body.items()
                if name != "notes" and row["fields"].get(name) != value
            ]
        return wrong

    async def checks(self, say: Say) -> set[int]:
        """Say how each check went. Returns the numbers of those that failed."""
        failed: set[int] = set()
        for number, title, check in (
            (1, "sending is still off", self.check_switch),
            (2, "all 24 hours are recorded and accepted", self.check_hours),
            (3, "nothing was sent or queued", self.check_nothing_sent),
            (5, "the export holds the 24 hours as recorded", self.check_export),
        ):
            try:
                wrong = await check()
            except Stopped as stop:
                wrong = [str(stop)]
            if wrong:
                failed.add(number)
            more = f" and {len(wrong) - 3} more" if len(wrong) > 3 else ""
            say(
                f"FAIL  Check {number}, {title}: {'; '.join(wrong[:3])}{more}."
                if wrong
                else f"PASS  Check {number}, {title}."
            )
        return failed


async def run(
    client: httpx.AsyncClient,
    day: date,
    environ: Mapping[str, str],
    say: Say = print,
) -> int:
    """The whole rehearsal. Returns the exit status."""
    session = ""
    rehearsal: Rehearsal | None = None
    nothing_went_out = False
    try:
        check_day(day, datetime.now(UTC))
        account = credentials(environ)
        rehearsal = Rehearsal(client, day)
        try:
            signed_in = await rehearsal.call(
                "POST",
                f"{API}/auth/sessions",
                json={**account, "client_type": "rehearsal"},
            )
            session = signed_in["session_token"]
            client.headers["Authorization"] = f"Bearer {signed_in['access_token']}"
            await rehearsal.refuse_unless_ready()
        except Stopped as stop:
            raise Refused(str(stop)) from stop
        await rehearsal.record_and_approve()
        say(f"Recorded and approved {len(rehearsal.saved)} made-up hours for {day}.")
        failed = await rehearsal.checks(say)
        nothing_went_out = failed.isdisjoint({1, 3})
        return 1 if failed else 0
    except Refused as refusal:
        say(f"REFUSED  {str(refusal).rstrip('.')}. No hour was recorded.")
        return 2
    except Stopped as stop:
        say(f"FAIL  Stopped: {stop}")
        return 1
    finally:
        # Also after Ctrl+C or an error nobody expected: say what is left behind.
        if rehearsal and rehearsal.writing and not nothing_went_out:
            say(
                f"At least {len(rehearsal.saved)} hours of {day} stay in staging's register."
                " On staging, make sure that sending is off, look at the sends of these"
                " hours and reject a leftover draft. Change nothing in production."
                " Choose another day next time."
            )
        if session:
            await _sign_out(client, session, say)


async def _sign_out(client: httpx.AsyncClient, session: str, say: Say) -> None:
    try:
        answer = await client.post(
            f"{API}/auth/sessions/logout", json={"session_token": session}
        )
        problem = "" if answer.is_success else str(answer.status_code)
    except httpx.HTTPError as error:
        problem = type(error).__name__
    if problem:
        say(f"Could not sign out ({problem}); the session ends by itself.")


def staging_client() -> httpx.AsyncClient:
    """No proxy or certificate setting of the shell may touch a call with a password."""
    return httpx.AsyncClient(
        base_url=STAGING,
        timeout=TIMEOUT_SECONDS,
        headers={"User-Agent": USER_AGENT},
        trust_env=False,
    )


async def _main(day: date) -> int:
    async with staging_client() as client:
        return await run(client, day, os.environ)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--day",
        required=True,
        type=date.fromisoformat,
        help="The past UTC day to fill, YYYY-MM-DD. It must hold no hours yet",
    )
    sys.exit(asyncio.run(_main(parser.parse_args().day)))


if __name__ == "__main__":
    main()
