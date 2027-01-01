"""What every area of the sample data shares: where it may run, and what it may not do."""

from __future__ import annotations

import secrets
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import event, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.sql.dml import Insert

from src import outbox
from src.auth.models import User, UserRoleAssignment
from src.auth.schemas import UserCreate
from src.auth.service import create_user
from src.notifications import service as notification_service
from src.notifications.models import SuppressionReason
from src.utils.datetime import utc_now

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterable, Iterator, Mapping

    from sqlalchemy.orm import ORMExecuteState, Session

#: Key, first name and last name of a sample account.
type Account = tuple[str, str, str]

ENABLE_VAR: Final = "SAMPLE_SEED_ENABLED"
EMAIL_DOMAIN: Final = "example.com"
#: Database servers a developer's own machine uses: itself, or the local Compose
#: container. Not ``db``: that is the name in the deployed stacks.
LOCAL_SERVERS: Final = frozenset(
    {"localhost", "127.0.0.1", "::1", "grenmet-postgres", "host.docker.internal"}
)
#: Address parts that a URL's query can replace, after they were checked.
_OVERRIDES: Final = frozenset(
    {"host", "hostaddr", "port", "service", "database", "dbname"}
)
_LOCK_ID: Final = 73190509

#: Tables whose rows leave the system or reach a person: queued work, mail, bell
#: notifications, warning deliveries, social posts and WMO sends.
OUTGOING_TABLES: Final = frozenset(
    {
        "outbox",
        "outbound_email",
        "notification",
        "notification_delivery",
        "notification_occurrence",
        "job_event",
        "eregister_send",
        "content_distribution_delivery",
    }
)


class SampleSeedRefusedError(RuntimeError):
    """Sample data may not be loaded here. Nothing was written."""


class OutgoingRefusedError(RuntimeError):
    """The seed was about to queue something that would leave the system."""


@dataclass(frozen=True)
class Database:
    """One database the run would write to, by address and name (never a password)."""

    label: str
    server: str
    name: str
    port: int = 5432

    @property
    def address(self) -> tuple[str, int]:
        # As written: two names of this machine can still be two different servers.
        return self.server, self.port


def database_of(label: str, url: str | None) -> Database | None:
    if not url:
        return None
    parsed = make_url(url)
    if _OVERRIDES & parsed.query.keys():
        raise SampleSeedRefusedError(
            f"Refusing to load sample data: the address of the {label} database names "
            "its server or database a second time, after the '?'"
        )
    return Database(
        label, parsed.host or "", parsed.database or "", parsed.port or 5432
    )


def check_allowed(
    environment: str, environ: Mapping[str, str], databases: Iterable[Database]
) -> None:
    """Raise unless this is local development, or staging with the flag set.

    Every database is checked, not only the main one: each has an address of its own.
    Locally they must share one server: a deployed weather database has the same name as
    a local one, so a tunnel to it would look local by itself.
    """
    databases = list(databases)
    if environment not in ("local", "staging"):
        raise SampleSeedRefusedError(
            f"Refusing to load sample data: ENVIRONMENT is '{environment}', "
            "it must be 'local' or 'staging'"
        )
    if environment == "staging":
        if environ.get(ENABLE_VAR, "").strip().lower() != "true":
            raise SampleSeedRefusedError(
                f"Refusing to load sample data: set {ENABLE_VAR}=true to opt in"
            )
        for database in databases:
            if not database.name.endswith("_staging"):
                raise SampleSeedRefusedError(
                    f"Refusing to load sample data: the {database.label} database "
                    f"'{database.name}' is not a staging one (its name must end with "
                    "'_staging')"
                )
        return
    for database in databases:
        if database.server not in LOCAL_SERVERS:
            raise SampleSeedRefusedError(
                f"Refusing to load sample data: the {database.label} database is on "
                f"'{database.server}', which is not this machine"
            )
        if database.name.endswith(("_staging", "_prod", "_production")):
            raise SampleSeedRefusedError(
                f"Refusing to load sample data: the {database.label} database "
                f"'{database.name}' is not a local one"
            )
    if len({database.address for database in databases}) > 1:
        raise SampleSeedRefusedError(
            "Refusing to load sample data: the databases are not all on the same "
            "server and port, written the same way"
        )


@dataclass
class SeedResult:
    created: list[str] = field(default_factory=list)
    #: What was left alone, and why, in words for the person who runs it.
    skipped: list[str] = field(default_factory=list)


def forbid_outgoing(session: AsyncSession) -> None:
    """Make ``session`` refuse to save a row in any of ``OUTGOING_TABLES``.

    The run stops with an error rather than sending: the samples are chosen so that
    nothing is queued, and this proves it on every run, also after the code it calls
    has changed. It does not see SQL written as text, nor a session of another database:
    no service called here writes to one of these tables that way.
    """

    def refuse(name: str) -> None:
        if name in OUTGOING_TABLES:
            raise OutgoingRefusedError(f"The sample data tried to write to '{name}'")

    def before_flush(orm: Session, _context: Any, _instances: Any) -> None:
        for row in orm.new:
            refuse(row.__tablename__)

    def on_execute(state: ORMExecuteState) -> None:
        if isinstance(state.statement, Insert):
            refuse(getattr(state.statement.table, "name", ""))

    event.listen(session.sync_session, "before_flush", before_flush)
    event.listen(session.sync_session, "do_orm_execute", on_execute)


@asynccontextmanager
async def one_run_at_a_time(session: AsyncSession) -> AsyncIterator[None]:
    """Hold a session-level advisory lock, on a connection of its own, for the run.

    ``session.commit()`` gives its connection back to the pool, and the lock belongs to
    the connection that took it. A second run waits, then finds the first one's rows.
    """
    bind = session.bind
    assert isinstance(bind, AsyncEngine), "the sample seed needs an async engine"
    async with bind.connect() as connection:
        await connection.execute(text("SELECT pg_advisory_lock(:id)"), {"id": _LOCK_ID})
        await connection.commit()
        try:
            yield
        finally:
            await connection.execute(
                text("SELECT pg_advisory_unlock(:id)"), {"id": _LOCK_ID}
            )
            await connection.commit()


async def own_account(
    session: AsyncSession,
    email: str,
    username: str,
    names: tuple[str, str] | None = None,
) -> User | None:
    """The account an earlier run made, or None. Refused when it is anybody else's.

    Nobody receives mail at the address or knows the password, so a confirmed address
    without any sign-in is what a run leaves behind and a person does not.
    """
    held = list(
        await session.scalars(
            select(User).where(
                (func.lower(User.email) == email)
                | (func.lower(User.username) == username)
            )
        )
    )
    if not held:
        return None
    user = held[0]
    granted = await session.scalar(
        select(UserRoleAssignment.id).where(UserRoleAssignment.user_id == user.id)
    )
    if (
        len(held) == 1
        and (user.email, user.username) == (email, username)
        and (names is None or (user.first_name, user.last_name) == names)
        and user.is_active
        and user.email_verified_at is not None
        and user.last_login_at is None
        and user.phone_e164 is None
        and not user.registration_pending
        and not user.is_superuser
        and user.cms_access == "none"
        and user.cms_signal_access == "none"
        and not user.roles
        and granted is None
    ):
        return user
    raise SampleSeedRefusedError(
        f"The address {email} or the username {username} belongs to an account this "
        "tool did not make, or somebody has changed that account since. Look at it in "
        "the staff admin first"
    )


def _sample_identity(key: str) -> tuple[str, str]:
    return f"sample-{key}@{EMAIL_DOMAIN}", "sample_" + key.replace("-", "_")


async def check_sample_accounts(
    session: AsyncSession, accounts: Iterable[Account]
) -> None:
    """Refuse the run before its first write when one of its accounts is not its own."""
    for key, first_name, last_name in accounts:
        await own_account(session, *_sample_identity(key), (first_name, last_name))


async def sample_user(
    session: AsyncSession, key: str, first_name: str, last_name: str, result: SeedResult
) -> User:
    """An invented account nobody can sign in to: its password is random and dropped.

    It gets no role, so it never becomes a recipient of duty or staff mail.
    """
    email, username = _sample_identity(key)
    held = await own_account(session, email, username, (first_name, last_name))
    if held is not None:
        return held
    user = await create_user(
        session=session,
        user_create=UserCreate(
            email=email,
            username=username,
            password=secrets.token_urlsafe(24),
            first_name=first_name,
            last_name=last_name,
        ),
    )
    user.email_verified_at = utc_now()
    await session.commit()
    result.created.append(f"account:{email}")
    return user


async def do_not_mail(session: AsyncSession, user: User) -> None:
    """Put an invented address on the do-not-mail list, for what happens after the run.

    A tester who decides a sample form causes a mail to its author. The caller commits.
    """
    await notification_service.suppress_email(
        session=session,
        email=user.email,
        reason=SuppressionReason.HARD_BOUNCE,
        source_event_id="sample-data",
    )


@contextmanager
def nothing_queued() -> Iterator[None]:
    """Services called in this block tell nobody, and post nothing to other modules.

    In this process only, and only here. ``forbid_outgoing`` still stands behind it: a
    module that reaches either function by another name stops the run.
    """
    notify, enqueue = notification_service.notify, outbox.enqueue

    async def tell_nobody(*_args: Any, **_kwargs: Any) -> int:
        return 0

    async def queue_nothing(*_args: Any, **_kwargs: Any) -> bool:
        return False

    notification_service.notify = tell_nobody
    outbox.enqueue = queue_nothing
    try:
        yield
    finally:
        notification_service.notify = notify
        outbox.enqueue = enqueue


def acting_as(user: User) -> User:
    """``user`` as the author of sample records, allowed to do what the seed does.

    Services check permissions on the ``User`` they are given. This is a copy that is
    never added to a session, so the stored account keeps no rights at all.
    """
    return User(
        id=user.id,
        email=user.email,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
        hashed_password="",
        is_active=True,
        is_superuser=True,
        registration_pending=False,
    )
