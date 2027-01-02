"""Redis-backed account lockout for the login path.

Fail-open by design: if Redis is unconfigured or unreachable, lockout is disabled
rather than blocking logins. This guarantees an infra problem can never lock every
user out. An unreachable store is alerted once per outage (error log and Sentry,
``src.rate_limit.report_store_unavailable``, #2342). When REDIS_URL is unset (e.g.
tests, simple dev) it is a no-op, so the login flow is unchanged.
"""

from __future__ import annotations

import logging
from math import ceil

from redis.asyncio import Redis

from src.auth.config import auth_settings
from src.rate_limit import report_store_unavailable, store_recovered
from src.redis_config import REQUEST_REDIS_TIMEOUT_SECONDS, redis_config

logger = logging.getLogger(__name__)

STORE_SOURCE = "auth lockouts"


def _log_store_failure(message: str, exc: Exception) -> None:
    """Warn with the exception type only (#3767).

    No ``exc_info``: the lockout keys embed the sign-in address, and a store error
    can quote the key or command that failed."""
    logger.warning("%s (%s)", message, type(exc).__name__)


class LoginLockout:
    def __init__(
        self,
        *,
        redis_url: str | None,
        max_attempts: int,
        lockout_seconds: int,
        window_seconds: int,
        client: Redis | None = None,
        prefix: str = "login",
    ) -> None:
        self._prefix = prefix
        self._redis_url = redis_url
        self._max = max_attempts
        self._lock_ttl = lockout_seconds
        self._window = window_seconds
        self._client = client
        self._enabled = bool(redis_url or client is not None)

    async def _get_client(self) -> Redis | None:
        if self._client is not None:
            return self._client
        if not self._redis_url:
            return None
        self._client = Redis.from_url(
            self._redis_url,
            decode_responses=True,
            socket_timeout=REQUEST_REDIS_TIMEOUT_SECONDS,
            socket_connect_timeout=REQUEST_REDIS_TIMEOUT_SECONDS,
        )
        return self._client

    def _fail_key(self, identifier: str) -> str:
        return f"{self._prefix}:fail:{identifier.strip().lower()}"

    def _lock_key(self, identifier: str) -> str:
        return f"{self._prefix}:lock:{identifier.strip().lower()}"

    async def is_locked(self, identifier: str) -> bool:
        if not self._enabled:
            return False
        try:
            client = await self._get_client()
            if client is None:
                return False
            locked = bool(await client.exists(self._lock_key(identifier)))
        except Exception as exc:
            _log_store_failure("Login lockout check failed; allowing login", exc)
            report_store_unavailable(STORE_SOURCE)
            return False
        store_recovered(STORE_SOURCE)
        return locked

    async def record_failure(self, identifier: str) -> bool:
        """Count one failure; True only when this call just set the lock."""
        if not self._enabled:
            return False
        try:
            client = await self._get_client()
            if client is None:
                return False
            key = self._fail_key(identifier)
            # One MULTI transaction, as in allow(): the key is never left without a TTL.
            async with client.pipeline(transaction=True) as pipe:
                pipe.set(key, 0, nx=True, ex=self._window)
                pipe.incr(key)
                _, count = await pipe.execute()
            just_locked = False
            if int(count) >= self._max:
                just_locked = bool(
                    await client.set(
                        self._lock_key(identifier), "1", ex=self._lock_ttl, nx=True
                    )
                )
        except Exception as exc:
            _log_store_failure("Login lockout record failed", exc)
            report_store_unavailable(STORE_SOURCE)
            return False
        store_recovered(STORE_SOURCE)
        return just_locked

    async def allow(self, identifier: str) -> bool:
        """Count one attempt and say whether it is within the limit.

        One INCR decides, so concurrent requests cannot all pass a check made
        before any of them counted. Fails open like the rest of this class.
        """
        attempt = await self._count_attempt(identifier, read_ttl=False)
        return attempt is None or attempt[0] <= self._max

    async def retry_after_for_attempt(self, identifier: str) -> int:
        """Count one attempt. Return zero if allowed, or seconds until the window ends."""
        attempt = await self._count_attempt(identifier, read_ttl=True)
        if attempt is None or attempt[0] <= self._max:
            return 0
        return max(1, ceil(attempt[1] / 1000))

    async def _count_attempt(
        self, identifier: str, *, read_ttl: bool
    ) -> tuple[int, int] | None:
        if not self._enabled:
            return None
        try:
            client = await self._get_client()
            if client is None:
                return None
            key = self._fail_key(identifier)
            # One MULTI transaction: the key is created with its TTL (SET NX EX)
            # and counted (INCR) together, so it can never exist without a TTL.
            async with client.pipeline(transaction=True) as pipe:
                pipe.set(key, 0, nx=True, ex=self._window)
                pipe.incr(key)
                if read_ttl:
                    pipe.pttl(key)
                _, count, *ttl = await pipe.execute()
        except Exception as exc:
            # Fail open: a broken store must not block requests.
            _log_store_failure("Rate limit check failed; allowing request", exc)
            report_store_unavailable(STORE_SOURCE)
            return None
        store_recovered(STORE_SOURCE)
        return int(count), int(ttl[0]) if ttl else 0

    async def reset(self, identifier: str) -> None:
        if not self._enabled:
            return
        try:
            client = await self._get_client()
            if client is None:
                return
            await client.delete(self._fail_key(identifier), self._lock_key(identifier))
        except Exception as exc:
            _log_store_failure("Login lockout reset failed", exc)
            report_store_unavailable(STORE_SOURCE)
            return
        store_recovered(STORE_SOURCE)


# Password proofs count on two keys (#2342). The account key counts every failure for
# the email, from anywhere, and locks at the higher LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT.
# The address key counts failures for the email from one client address and locks at
# LOGIN_MAX_FAILED_ATTEMPTS, so a stranger guessing from one place locks only their own
# attempts. The account key keeps the old threshold, so spreading guesses over many
# addresses buys an attacker nothing new. Both apply to unknown
# emails exactly as to known ones. Use the helpers below, not the keys directly.
login_lockout = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=auth_settings.LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT,
    lockout_seconds=auth_settings.LOGIN_LOCKOUT_SECONDS,
    window_seconds=auth_settings.LOGIN_FAILURE_WINDOW_SECONDS,
)
login_address_lockout = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=auth_settings.LOGIN_MAX_FAILED_ATTEMPTS,
    lockout_seconds=auth_settings.LOGIN_LOCKOUT_SECONDS,
    window_seconds=auth_settings.LOGIN_FAILURE_WINDOW_SECONDS,
    prefix="loginaddr",
)
# The "address" of a password proof made inside a signed-in session (change password,
# turn off two-step verification, change email). A stolen session gets the per-address
# threshold, not the account-wide one.
SIGNED_IN = "signed-in"


def _address_key(email: str, address: str) -> str:
    return f"{email.strip().lower()}|{address}"


async def sign_in_locked(email: str, address: str) -> bool:
    """True when the account, or this account from this address, is locked."""
    return await login_lockout.is_locked(
        email
    ) or await login_address_lockout.is_locked(_address_key(email, address))


async def record_sign_in_failure(email: str, address: str) -> bool:
    """Count one wrong password (or emailed code) on both keys.

    True when this failure set a lock on either key (the lockout audit row, #2916)."""
    by_address = await login_address_lockout.record_failure(
        _address_key(email, address)
    )
    by_account = await login_lockout.record_failure(email)
    return by_address or by_account


async def reset_sign_in(email: str, address: str) -> None:
    """A proof succeeded: clear the account count and this address's count."""
    await login_address_lockout.reset(_address_key(email, address))
    await login_lockout.reset(email)


# Authenticator codes checked on signed-in routes (activate, disable; #1533). Its own
# key, not the sign-in one: a stolen session that guesses codes must not lock the
# owner's password sign-in. Keyed on the account id, so it does not move with the email.
# It shares LOGIN_MAX_FAILED_ATTEMPTS with the per-address sign-in key, so it locks after
# 5 wrong codes since #2342 (10 before).
factor_lockout = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=auth_settings.LOGIN_MAX_FAILED_ATTEMPTS,
    lockout_seconds=auth_settings.LOGIN_LOCKOUT_SECONDS,
    window_seconds=auth_settings.LOGIN_FAILURE_WINDOW_SECONDS,
    prefix="factor",
)


def normalised_address(email: str) -> str:
    """The key for send limits: one mailbox, one key.

    Lowercase, the part after a "+" removed, and for Gmail the dots removed and
    googlemail.com treated as gmail.com. Only the key changes; mail still goes
    to the address the person typed.
    """
    local, _, domain = email.strip().lower().rpartition("@")
    local = local.split("+", 1)[0]
    if domain in {"gmail.com", "googlemail.com"}:
        domain = "gmail.com"
        local = local.replace(".", "")
    return f"{local}@{domain}"


# Emailed codes. Each limit fails open without Redis, like login lockout.
# Five code requests per mailbox per hour (email bombing).
email_code_send_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=5,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="codesend",
)
# One code per mailbox per cooldown. A request inside the cooldown is ignored
# silently, so no one can replace a live code faster than this.
email_code_cooldown = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=1,
    lockout_seconds=60,
    window_seconds=60,
    prefix="codecool",
)
# Codes that prove who owns a closed account (#5140). Their own counts: a stranger who
# keeps asking for sign-in codes must not use up the owner's way back.
closed_account_send_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=5,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="closedcode",
)
closed_account_cooldown = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=1,
    lockout_seconds=60,
    window_seconds=60,
    prefix="closedcool",
)
closed_account_ip_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=20,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="closedip",
)
personal_export_start_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=20,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="personalexportstart",
)
# Twenty code requests per client address per hour, across all mailboxes.
email_code_ip_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=20,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="codeip",
)
# New accounts created through Google (#2513): ten per client address per hour.
google_signup_ip_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=10,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="googlesignup",
)
# Password setup links (/auth/password/setup): the same mailbox rule as codes.
password_setup_send_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=5,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="setupsend",
)
password_setup_ip_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=20,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="setupip",
)


# Password recovery (/auth/password/recovery): the same caps as emailed codes, on
# their own keys, so recovery mail cannot be used to bomb a mailbox (#2342).
password_recovery_send_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=5,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="recoverysend",
)
password_recovery_ip_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=20,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="recoveryip",
)


# Passkeys (ADR-0082 decision 8). Fail open without Redis like the limits above, so the
# single-use challenge store is the real guard. Options are limited by the route (30 a
# minute per client address).
# Failed verifications: ten an hour per account, counted only after a valid challenge
# and credential (the per-address limit is the route's).
passkey_fail_account_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=10,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="passkeyfailacct",
)
# Make ceremonies started: ten an hour per account.
passkey_make_limit = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=10,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="passkeymake",
)


def rate_limit_store_warning() -> str | None:
    """Name the fail-open state when Redis is not configured outside local work."""
    if redis_config.REDIS_URL or auth_settings.ENVIRONMENT == "local":
        return None
    return (
        "REDIS_URL is not set: the emailed-code send cap, code cooldown, per-IP code "
        "limit, password-setup and password-recovery link limits, test-email mailbox "
        "cap, download start limit and login lockouts are DISABLED (they fail open)."
    )
