"""The read-only console role for automated staging checks (#4343)."""

from src.auth.permissions import ALL_PERMISSION_KEYS, DEFAULT_ROLES

# Write keys the other console roles hold, listed by hand so this check is independent.
KNOWN_WRITE_KEYS = frozenset(
    {
        "moderation.organisers.decide",
        "user.support.manage",
        "organisations.platform.manage",
        "organisations.sites.manage",
        "organisations.api_keys.revoke",
        "billing.manage",
        "feature_flags.manage",
    }
)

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
    assert set(keys) <= ALL_PERMISSION_KEYS
    assert not set(keys) & KNOWN_WRITE_KEYS
