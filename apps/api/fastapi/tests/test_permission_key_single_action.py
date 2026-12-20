"""One permission key, one kind of action (#3424), as a ratchet.

A key that lets its holder both create and cancel (or approve, publish, delete...) cannot
be granted to a role without granting everything it covers. Issue #3424 splits such keys
one slice at a time; this test makes sure the list of offenders can only shrink.

How it works. Every API route is read from the live route table. The permission keys a
route names are found the way ``tests/test_permission_matrix.py`` finds them (the
handler's and its dependencies' string constants that are declared keys). Routes are
grouped by key and each route gets one action kind from its HTTP method and the last
path segment:

* ``read``: GET. Reads never count as a mixed kind (a read key may sit beside a write).
* ``write``: create, edit and discard one's own draft. POST (default), PUT, PATCH and the
  POST verb ``discard``. These three are one kind on purpose: making a draft, changing it
  and throwing it away is one job, and splitting it would give no real least-privilege
  gain.
* ``delete``: the DELETE method.
* ``approve``: POST ``approve``, ``accept``, ``acceptance``, ``confirm``, ``decline``,
  ``reject``, ``live-approval``.
* ``publish``: POST ``publish``, ``issue``, ``submit``.
* ``cancel``: POST ``cancel``, ``void``, ``unvoid``, ``voids``, ``revoke``, ``withdraw``,
  ``expire``, ``disable``, ``no-show``.
* ``close``: POST ``close``, ``reopen``, ``end``, ``pause``, ``resume``.
* ``refund``: POST ``refunds``, ``wipay-refunds``, ``payouts`` (money leaves).

A key fails when its routes hold more than one kind other than ``read``. ``KNOWN_MIXED``
lists today's offenders with the exact kinds each covers and why; the test also fails
when a listed key no longer offends, or covers a different set of kinds, so an entry is
deleted the day its key is split (and never grows silently).

Limits, stated so nobody over-reads a pass: the walk sees only keys a route names in its
handler or dependencies. Keys checked deeper, inside a service function (most of HR and
CAP, aviationmet, eRegister, the operations log), are invisible here; they are tracked in
#3424 and move into this test when their check moves to the route. Routes under the
``me`` and ``public`` zones are included, but they name no organisation or admin keys.
"""

from collections import defaultdict

from fastapi.routing import APIRoute, iter_route_contexts

from src.config import settings
from src.main import app
from tests.test_permission_matrix import _keys_named

API = settings.API_V1_STR
READ = "read"
IGNORED_METHODS = frozenset({"HEAD", "OPTIONS"})

#: Last path segment of a POST route -> kind. Any other POST segment is ``write``.
POST_VERBS: dict[str, str] = {
    "approve": "approve",
    "accept": "approve",
    "acceptance": "approve",
    "confirm": "approve",
    "decline": "approve",
    "reject": "approve",
    "live-approval": "approve",
    "publish": "publish",
    "issue": "publish",
    "submit": "publish",
    "cancel": "cancel",
    "void": "cancel",
    "unvoid": "cancel",
    "voids": "cancel",
    "revoke": "cancel",
    "withdraw": "cancel",
    "expire": "cancel",
    "disable": "cancel",
    "no-show": "cancel",
    "close": "close",
    "reopen": "close",
    "end": "close",
    "pause": "close",
    "resume": "close",
    "refunds": "refund",
    "wipay-refunds": "refund",
    "payouts": "refund",
    "discard": "write",
}

#: key -> (kinds it covers today, why). May only shrink; never add a key to pass.
KNOWN_MIXED: dict[str, tuple[tuple[str, ...], str]] = {
    "billing.manage": (
        ("cancel", "delete", "publish", "write"),
        "one key runs the invoice lifecycle: draft, issue, void, delete",
    ),
    "bookings.deposits.manage": (
        ("delete", "write"),
        "records and clears a received deposit: one set-and-unset pair",
    ),
    "bookings.write": (
        ("approve", "cancel", "write"),
        "legacy booking key named beside the specific confirm, cancel and "
        "decline keys on those routes (any-of); the specific keys already exist",
    ),
    "commerce.catalogue.manage": (
        ("delete", "write"),
        "catalogue edits plus removing a product from the favourites",
    ),
    "events.door.scan": (
        ("cancel", "close", "write"),
        "door staff key: create scan jobs, invite volunteers, revoke, end a job",
    ),
    "events.ops.door": (
        ("cancel", "close", "write"),
        "staff twin of events.door.scan, named on the same routes",
    ),
    "events.organiser.manage": (
        ("cancel", "close", "write"),
        "organiser self-service: profile edits, cancel an event, close the till",
    ),
    "events.refunds.issue": (
        ("cancel", "refund"),
        "named on both cancel-order and refund-order (audit E2, staff twin only)",
    ),
    "incidents.incidents.private": (
        ("close", "write"),
        "privacy gate named beside the action key on every incident write; "
        "the action keys carry the real split (audit C2)",
    ),
    "organisations.platform.manage": (
        ("delete", "write"),
        "platform control plane: create, edit and remove (audit B4)",
    ),
    "rewards.challenges.manage": (
        ("close", "write"),
        "create and edit plus pause and resume a challenge",
    ),
    "rewards.programs.manage": (
        ("close", "write"),
        "create and edit plus pause and resume a programme",
    ),
    "safety.cases.write": (
        ("publish", "write"),
        "case create and edit plus submitting the investigation (audit C1)",
    ),
    "safety.investigation.approve": (
        ("approve", "write"),
        "approve plus return and waive an investigation (audit C1)",
    ),
    "ticketing.events.manage": (
        ("cancel", "close", "write"),
        "event setup, close, ticket import, void and unvoid (ADR-0076)",
    ),
    "ticketing.gates.manage": (
        ("cancel", "write"),
        "gate pairing and scan exports plus revoking a pairing (ADR-0076)",
    ),
    "user.manage": (
        ("delete", "write"),
        "edit and delete a user account (audit D2)",
    ),
    "user.roles.assign": (
        ("delete", "write"),
        "assign and unassign a role: one grant-and-remove pair (audit D2)",
    ),
    "user.sign_in_setup.issue": (
        ("delete", "write"),
        "issue and discard a sign-in setup link: one issue-and-undo pair",
    ),
}


def classify(method: str, path: str) -> str:
    """Action kind of one route (see the module docstring for the taxonomy)."""
    if method == "GET":
        return READ
    if method == "DELETE":
        return "delete"
    last = [segment for segment in path.split("/") if segment][-1]
    if method == "POST":
        return POST_VERBS.get(last, "write")
    return "write"


def _kinds_by_key() -> dict[str, dict[str, list[str]]]:
    kinds: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
    for context in iter_route_contexts(app.routes):
        route = context.original_route
        path = context.path_format
        if not isinstance(route, APIRoute) or path is None:
            continue
        if not path.startswith(f"{API}/"):
            continue
        keys = _keys_named(route)
        for method in sorted((context.methods or set()) - IGNORED_METHODS):
            relative = path.removeprefix(API)
            for key in keys:
                kinds[key][classify(method, relative)].append(f"{method} {relative}")
    return kinds


def _write_kinds(by_kind: dict[str, list[str]]) -> tuple[str, ...]:
    return tuple(sorted(kind for kind in by_kind if kind != READ))


def test_the_walk_sees_keys_and_every_kind() -> None:
    kinds = _kinds_by_key()
    assert len(kinds) > 100
    seen = {kind for by_kind in kinds.values() for kind in by_kind}
    assert seen >= {READ, "write", "delete", "approve", "publish", "cancel", "close"}


def test_classify_taxonomy() -> None:
    assert classify("GET", "/x/org/things") == READ
    assert classify("POST", "/x/org/things") == "write"
    assert classify("PATCH", "/x/org/things/{id}") == "write"
    assert classify("POST", "/x/org/things/{id}/discard") == "write"
    assert classify("DELETE", "/x/org/things/{id}") == "delete"
    assert classify("POST", "/x/org/things/{id}/approve") == "approve"
    assert classify("POST", "/x/org/things/{id}/issue") == "publish"
    assert classify("POST", "/x/org/things/{id}/void") == "cancel"
    assert classify("POST", "/x/org/things/{id}/reopen") == "close"


def test_a_key_guards_one_kind_of_write() -> None:
    """A key outside ``KNOWN_MIXED`` covers at most one non-read kind. Give the new
    action its own key instead of
    listing it."""
    offenders = {
        key: _write_kinds(by_kind)
        for key, by_kind in _kinds_by_key().items()
        if len(_write_kinds(by_kind)) > 1 and key not in KNOWN_MIXED
    }
    assert offenders == {}, (
        "Keys guarding more than one kind of action (split them, never list them):\n"
        + "\n".join(f"{key}: {kinds}" for key, kinds in sorted(offenders.items()))
    )


def test_known_mixed_keys_still_offend_and_have_not_grown() -> None:
    """The allow-list is a ratchet: delete an entry when its key is split, and a listed
    key may not pick up another kind of action."""
    kinds = _kinds_by_key()
    problems = []
    for key, (listed, reason) in sorted(KNOWN_MIXED.items()):
        current = _write_kinds(kinds.get(key, {}))
        if not reason.strip():
            problems.append(f"{key}: no reason")
        if len(current) <= 1:
            problems.append(f"{key}: no longer mixed ({current}); delete the entry")
        elif current != listed:
            problems.append(
                f"{key}: now covers {current}, listed {listed}; "
                "update only if it shrank, never to add a kind"
            )
    assert problems == [], "\n".join(problems)
