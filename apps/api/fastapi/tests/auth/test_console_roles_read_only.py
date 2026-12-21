"""The read-only console role for automated staging checks (#4343)."""

from src.auth.console_keys import CONSOLE_KEYS
from src.auth.permissions import DEFAULT_ROLES

WRITE_WORDS = (
    "manage",
    "decide",
    "revoke",
    "create",
    "update",
    "delete",
    "assign",
    "issue",
)


def test_console_auditor_holds_exactly_the_read_keys_the_staging_specs_need() -> None:
    _description, keys = DEFAULT_ROLES["console-auditor"]
    assert set(keys) == {
        "app.barrels-admin.access",
        "user.read.all",
        "audit.entries.read",
    }
    assert len(keys) == len(set(keys))


def test_console_auditor_holds_no_write_key() -> None:
    _description, keys = DEFAULT_ROLES["console-auditor"]
    for key in keys:
        assert not any(key.rsplit(".", 1)[-1] == word for word in WRITE_WORDS), key
        assert ".support." not in key, key
    assert set(keys) <= CONSOLE_KEYS
