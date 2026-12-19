"""Ratchet: no new sleep-based waits in the API tests (issue #2601).

A fixed sleep only guesses that a concurrent task has reached its lock. Wait on a real
signal instead: ``tests.utils.lock_waits.wait_until_blocked`` for database locks, an
``asyncio.Event`` for in-process ordering. A sleep that is the thing under test (a
timeout, a stub delay) stays when its line carries a comment starting ``# sleep-ok:``
with the reason. Sleeps written before the ratchet are counted per file in ``BASELINE``;
convert one and lower its count, never raise one.
"""

import re
from collections import Counter
from pathlib import Path

TESTS = Path(__file__).parent
SLEEP = re.compile(
    r"\b(?:asyncio|anyio|time)\.sleep\(\s*(?:0?\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)\s*\)"
)
SELF = Path(__file__).name

BASELINE: dict[str, int] = {
    "auth/test_breached_password_routes.py": 1,
    "auth/test_breached_passwords.py": 1,
    "auth/test_deleted_username_hold.py": 3,
    "auth/test_deletion_clears_email_log.py": 1,
    "auth/test_email_code_send_limit.py": 1,
    "auth/test_privileged_enrolment_code.py": 1,
    "auth/test_session_reuse.py": 1,
    "auth/test_sign_in_setup_lock_order.py": 1,
    "auth/test_signup_squatting.py": 1,
    "billing/test_no_network_in_transaction.py": 1,
    "bookings/test_about_and_gallery.py": 1,
    "bookings/test_external_calendar.py": 2,
    "bookings/test_waitlist.py": 1,
    "cap/test_cap_state_machine.py": 1,
    "cap/test_dispatch.py": 2,
    "cap/test_publish_pinning.py": 2,
    "cap/test_safe_fetch.py": 2,
    "janitorial/test_contractor_organisation.py": 1,
    "payments/test_payment_retries.py": 1,
    "telemetry/test_operational_metrics.py": 1,
    "test_email_resilience.py": 2,
    "test_eregister_send.py": 1,
    "test_fetch_iwxxm_schemas_retry.py": 1,
    "test_idempotency.py": 1,
    "test_mail_drain.py": 1,
    "test_migration_rehearsal_deadlock.py": 1,
    "webhooks_out/test_pinned_fetch.py": 1,
}


def _unreasoned_sleeps() -> Counter[str]:
    found: Counter[str] = Counter()
    for path in sorted(TESTS.rglob("*.py")):
        if path.name == SELF:
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            if SLEEP.search(line) and "# sleep-ok:" not in line:
                found[path.relative_to(TESTS).as_posix()] += 1
    return found


def test_no_new_sleep_based_waits() -> None:
    found = _unreasoned_sleeps()
    grown = {
        name: count for name, count in found.items() if count > BASELINE.get(name, 0)
    }
    assert not grown, (
        "new sleep-based waits (use wait_until_blocked or an asyncio.Event, or add "
        f"'# sleep-ok: <reason>'): {grown}"
    )


def test_baseline_only_shrinks() -> None:
    found = _unreasoned_sleeps()
    stale = {
        name: count for name, count in BASELINE.items() if found.get(name, 0) < count
    }
    assert not stale, f"lower these BASELINE counts to match the tests: {stale}"
