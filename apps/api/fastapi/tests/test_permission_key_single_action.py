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
* ``delete``: the DELETE method and POST ``erase``.
* ``approve``: POST ``approve``, ``accept``, ``acceptance``, ``confirm``, ``decline``,
  ``reject``, ``live-approval``, ``approve-registration``, ``decision``, ``resolve``,
  ``review``, ``return``, ``waiver``.
* ``publish``: POST ``publish``, ``emergency-publish``, ``issue``, ``submit``,
  ``resubmit``.
* ``cancel``: POST ``cancel``, ``void``, ``unvoid``, ``voids``, ``revoke``, ``withdraw``,
  ``expire``, ``no-show``, ``reverse``.
* ``close``: lifecycle steps. POST ``close``, ``reopen``, ``open``, ``end``, ``pause``,
  ``resume``, ``complete``, ``archive``, and the on/off pairs ``activate``,
  ``deactivate``, ``enable``, ``disable``, ``admin-activate``; ``offboard``.
* ``refund``: POST ``refunds``, ``refund``, ``wipay-refunds``, ``payouts`` (money leaves).

The verb is read from the last path segment of POST, PUT and PATCH alike, so an approve
done by PATCH would not hide (no PUT or PATCH route ends in a verb today). Reviewed
choices: on/off pairs sit in one kind because switching a thing off and on again is one
power; ``return`` (send back for rework) and ``resolve`` are review decisions; ``waiver``
is approve because excusing a requirement is the approver's decision, never the author's,
so it must not share a key with ``write``. A POST segment after an item id that is in
neither ``POST_VERBS`` nor ``UNKNOWN_POST_SEGMENTS`` fails the test, so a new verb is
classified or listed (with a reason) instead of silently counting as ``write``. Nouns
(``/{id}/notes``) are the listed ones: they create a child record.

A key fails when its routes hold more than one kind other than ``read``. ``KNOWN_MIXED``
lists today's offenders with the exact kinds each covers and why; the test also fails
when a listed key no longer offends, or covers a different set of kinds, so an entry is
deleted the day its key is split (and never grows silently).

Checks made in code (service, helper and handler bodies) are read by a second, static
scan further down and merged per key with the route findings. What the two scans do not
see, so a pass is not a clean bill: a key built at run time (``require_case_permission``
takes a suffix), a key held in a variable that is not a module-level constant with one
value across ``src``, and a check reached only through a method. Those stay in #3424.
"""

import ast
import re
from collections import defaultdict
from functools import cache
from pathlib import Path
from typing import NamedTuple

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
    "disable": "close",
    "resolve": "approve",  # decide a flag
    "review": "approve",  # a review decision
    "open": "close",  # open an incident: lifecycle, the other half of close
    "enable": "close",
    "deactivate": "close",
    "admin-activate": "close",
    "erase": "delete",
    "emergency-publish": "publish",
    "resubmit": "publish",
    "offboard": "close",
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
    # Real verbs that used to fall through to ``write`` (reviewed, #4500):
    "complete": "close",  # finish a booking: a lifecycle step
    "archive": "close",  # retire a document: lifecycle, reversible
    "activate": "close",  # opposite of archive or disable: lifecycle
    "return": "approve",  # send an investigation back: a review decision
    "waiver": "approve",  # waive an approval step: a review decision
    "approve-registration": "approve",
    "decision": "approve",  # decide an access request
    "reverse": "cancel",  # undo a posted entry
    "refund": "refund",  # money leaves, like ``refunds``
}

#: key -> (kinds it covers today, why). May only shrink; never add a key to pass.
KNOWN_MIXED: dict[str, tuple[tuple[str, ...], str]] = {
    "app.barrels-admin.access": (
        ("close", "write"),
        "console sign-in guard (CONSOLE_ACCESS_KEY): login and email-code write routes "
        "plus Google /complete, which only the verb table calls close",
    ),
    "billing.manage": (
        ("cancel", "delete", "publish", "write"),
        "one key runs the invoice lifecycle: draft, issue, void, delete",
    ),
    "bookings.deposits.manage": (
        ("delete", "write"),
        "records and clears a received deposit: one set-and-unset pair",
    ),
    "bookings.write": (
        ("approve", "cancel", "close", "write"),
        "legacy booking key named beside the specific confirm, cancel, complete and "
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
        ("cancel", "close", "publish", "refund", "write"),
        "organiser self-service: profile edits, resubmit, cancel an event, refund a "
        "ticket, close the till",
    ),
    "events.refunds.issue": (
        ("cancel", "refund"),
        "named on both cancel-order and refund-order (audit E2, staff twin only)",
    ),
    "hr.document.create": (
        ("close", "write"),
        "document key family named on create, edit, archive and activate (any-of)",
    ),
    "hr.document.manage": (
        ("close", "write"),
        "document key family named on create, edit, archive and activate (any-of)",
    ),
    "hr.document.read.department": (
        ("close", "write"),
        "read key named beside the write keys on document routes (any-of)",
    ),
    "incidents.incidents.write": (
        ("close", "write"),
        "open (lifecycle) beside create and edit on the write key (audit C2)",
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
    "rewards.manage": (
        ("approve", "write"),
        "admin console: post an adjustment and resolve a flag",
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


#: POST segments after a ``{param}`` that ``POST_VERBS`` does not know: either a noun (a
#: child record is created) or a verb nobody has classified. A new one fails until it is
#: put in ``POST_VERBS`` or here with a reason. May only shrink.
UNKNOWN_POST_SEGMENTS: dict[str, str] = {
    **dict.fromkeys(
        (
            "actions",
            "admissions",
            "attachments",
            "cases",
            "categories",
            "checklist-items",
            "comments",
            "consents",
            "contributing-factors",
            "damage",
            "entries",
            "exceptions",
            "members",
            "notes",
            "pairings",
            "parties",
            "payments",
            "prices",
            "resources",
            "risk-assessments",
            "scan-jobs",
            "stops",
            "timeline",
            "units",
            "visits",
            "volunteer-invites",
        ),
        "noun: creates a child record under the item (write)",
    ),
    **dict.fromkeys(
        (
            "consent",
            "finish",
            "handoff",
            "join",
            "leave",
            "login",
            "redeem",
            "resend-verification",
            "sign-in-setup",
            "start",
        ),
        "sign-in or app-membership flow step, not a guarded record action (write)",
    ),
    **dict.fromkeys(
        (
            "amend",
            "balance",
            "bufr-override",
            "check",
            "correct",
            "deposit-received",
            "email",
            "exports",
            "import",
            "manual-payments",
            "merge",
            "platform-fee",
            "postpone",
            "refresh",
            "reschedule",
            "rotate-secret",
            "sales",
            "status",
            "test",
            "till",
            "unverify",
            "verify",
        ),
        "verb outside the taxonomy, reviewed as a write of the item (own kind in #3424 where noted)",
    ),
}


def classify(method: str, path: str) -> str:
    """Action kind of one route (see the module docstring for the taxonomy)."""
    if method == "GET":
        return READ
    if method == "DELETE":
        return "delete"
    last = [segment for segment in path.split("/") if segment][-1]
    return POST_VERBS.get(last, "write")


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


def _unknown_post_segments() -> dict[str, list[str]]:
    """POST segments after a ``{param}`` that ``POST_VERBS`` does not know."""
    found: dict[str, list[str]] = defaultdict(list)
    for context in iter_route_contexts(app.routes):
        route = context.original_route
        path = context.path_format
        if not isinstance(route, APIRoute) or path is None or not _keys_named(route):
            continue
        if "POST" not in (context.methods or set()):
            continue
        segments = [segment for segment in path.removeprefix(API).split("/") if segment]
        last = segments[-1]
        if (
            last not in POST_VERBS
            and not last.startswith("{")
            and any(s.startswith("{") for s in segments[:-1])
        ):
            found[last].append(path.removeprefix(API))
    return found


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
    assert classify("PATCH", "/x/org/things/{id}/approve") == "approve"
    assert classify("POST", "/x/org/things/{id}/refund") == "refund"
    assert classify("POST", "/x/org/things/{id}/complete") == "close"
    assert classify("POST", "/x/org/things/{id}/waiver") == "approve"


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


# --- Checks made in code, not on the route (service and helper modules) --------------
#
# The route walk cannot see a key checked inside a function body, so a second, static
# scan reads ``src/**/*.py`` with ``ast`` (no app import, no call graph). It finds every
# call of a permission check (``CHECKERS``) and takes each argument that is a string
# literal, a constant of the same module, or a module-level constant whose name has one
# value across ``src``. The call is classified by the NAME of its enclosing function: the
# first underscore-separated word found in ``NAME_VERBS`` decides the kind. Functions
# whose name matches nothing are not guessed: each is listed in ``UNCLASSIFIED`` with a
# reason, and the list is a ratchet like the others (a stale or missing entry fails).
# ``read`` names are not counted. Router modules are scanned too, so a check inside a
# handler body counts; route and service findings are merged per key.
#
# A function that passes one of its own parameters on to a checker is itself a checker
# for that parameter (to a fixed point), so ``require_setup_organisation(key=...)`` or
# ``access.require_organisation_wide(..., PREPARE)`` count; at each call site the argument
# is taken, or the parameter's default when it is left out. A check inside a function
# named like a read still counts when that function is used as a guard (passed on as a
# value, e.g. ``Depends(get_hr_setup_user)``).
#
# What it cannot see: a key built at run time (``require_case_permission(suffix)``), a key
# held in a variable or attribute that is not a module-level constant with one value across
# ``src``, and a check reached only through a method (``self.x``). Those stay in #3424.

SRC = Path(__file__).resolve().parents[1] / "src"
CHECKERS = frozenset(
    {
        "require_permission",
        "require_any_permission",
        "require_org_permission",
        "require_organisation_permission",
        "require_global_permission",
        "require_commerce_permission",
        "has_permission",
        "has_org_permission",
        "can",
        "setup_organisation_ids",  # (session, actor, key): HR setup membership test
    }
)
#: Only a parameter named like a key is followed (not ``session`` or ``actor``).
KEY_PARAMETER = re.compile(r"key|permission")
KEY_SHAPE = re.compile(r"[a-z_]+(\.[a-z_][a-z_.-]*)+")
NAME_VERBS: dict[str, str] = {
    **dict.fromkeys(
        (
            "create",
            "add",
            "update",
            "edit",
            "set",
            "save",
            "upsert",
            "import",
            "duplicate",
            "put",
            "patch",
        ),
        "write",
    ),
    **dict.fromkeys(("delete", "remove", "discard"), "delete"),
    **dict.fromkeys(("approve", "reject", "decline", "accept"), "approve"),
    **dict.fromkeys(("publish", "issue", "submit"), "publish"),
    **dict.fromkeys(("cancel", "void", "revoke", "withdraw", "expire"), "cancel"),
    **dict.fromkeys(
        ("close", "reopen", "end", "activate", "deactivate", "enable", "disable"),
        "close",
    ),
    **dict.fromkeys(("get", "list", "read", "view", "export"), READ),
}
UNCLASSIFIED_KIND = "?"

Call = tuple[str, str, str]  # (file relative to apps/api/fastapi, function, key)


def _name_kind(function: str) -> str:
    words = function.strip("_").split("_")
    if "draft" in words and words[0] in {"delete", "remove", "discard"}:
        return "write"  # discarding one's own draft is part of drafting
    for word in words:
        if word in NAME_VERBS:
            return NAME_VERBS[word]
    return UNCLASSIFIED_KIND


@cache
def _parsed() -> dict[str, ast.Module]:
    return {
        path.relative_to(SRC.parent).as_posix(): ast.parse(path.read_text())
        for path in sorted(SRC.rglob("*.py"))
    }


def _constants(tree: ast.Module) -> dict[str, str]:
    found: dict[str, str] = {}
    for node in tree.body:
        if (
            isinstance(node, ast.Assign)
            and len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
            and KEY_SHAPE.fullmatch(node.value.value)
        ):
            found[node.targets[0].id] = node.value.value
    return found


@cache
def _unique_constants() -> dict[str, str]:
    values: dict[str, set[str]] = defaultdict(set)
    for tree in _parsed().values():
        for name, value in _constants(tree).items():
            values[name].add(value)
    return {name: next(iter(v)) for name, v in values.items() if len(v) == 1}


def _callee(node: ast.Call) -> str:
    func = node.func
    if isinstance(func, ast.Name):
        return func.id
    return func.attr if isinstance(func, ast.Attribute) else ""


class _Def(NamedTuple):
    params: tuple[str, ...]
    forwarded: frozenset[str]
    defaults: dict[str, str]  # parameter -> key its default resolves to
    required: int  # parameters without a default: a call must supply this many
    keyword_only: frozenset[str]


def _key_of(node: ast.expr | None, local: dict[str, str]) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        value = node.value
    elif isinstance(node, ast.Name):
        value = local.get(node.id) or _unique_constants().get(node.id, "")
    elif isinstance(node, ast.Attribute):
        value = _unique_constants().get(node.attr, "")
    else:
        return None
    return value if KEY_SHAPE.fullmatch(value) else None


def _params(function: ast.FunctionDef | ast.AsyncFunctionDef) -> tuple[str, ...]:
    args = function.args
    names = [a.arg for a in (*args.posonlyargs, *args.args, *args.kwonlyargs)]
    return tuple(name for name in names if name not in {"self", "cls"})


def _defaults(
    function: ast.FunctionDef | ast.AsyncFunctionDef, local: dict[str, str]
) -> dict[str, str]:
    args = function.args
    positional = [*args.posonlyargs, *args.args]
    found: dict[str, str] = {}
    pairs = [
        *zip(
            positional[len(positional) - len(args.defaults) :],
            args.defaults,
            strict=False,
        ),
        *(
            (a, d)
            for a, d in zip(args.kwonlyargs, args.kw_defaults, strict=True)
            if d is not None
        ),
    ]
    for arg, default in pairs:
        key = _key_of(default, local)
        if key:
            found[arg.arg] = key
    return found


def _bound(call: ast.Call, definition: _Def, parameter: str) -> ast.expr | None:
    for keyword in call.keywords:
        if keyword.arg == parameter:
            return keyword.value
    if parameter in definition.keyword_only:
        return None
    index = definition.params.index(parameter)
    return call.args[index] if index < len(call.args) else None


@cache
def _functions() -> list[
    tuple[str, ast.FunctionDef | ast.AsyncFunctionDef, list[ast.Call]]
]:
    found = []
    for file, tree in _parsed().items():
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                calls = [c for c in ast.walk(node) if isinstance(c, ast.Call)]
                found.append((file, node, calls))
    return found


@cache
def _derived() -> dict[str, list[_Def]]:
    """Functions that pass one of their own parameters to a checker, to a fixed point."""
    found: dict[tuple[str, str], _Def] = {}
    changed = True
    while changed:
        changed = False
        by_name = _by_name(found)
        for file, function, calls in _functions():
            params = _params(function)
            before = found.get((file, function.name))
            forwarded = set(before.forwarded) if before else set()
            for call in calls:
                callee = _callee(call)
                if callee in CHECKERS:
                    passed = [*call.args, *(k.value for k in call.keywords)]
                else:
                    passed = []
                    for definition in by_name.get(callee, []):
                        for parameter in definition.forwarded:
                            value = _bound(call, definition, parameter)
                            if value is not None:
                                passed.append(value)
                forwarded.update(
                    a.id
                    for a in passed
                    if isinstance(a, ast.Name)
                    and a.id in params
                    and KEY_PARAMETER.search(a.id)
                )
            if forwarded and (before is None or forwarded != before.forwarded):
                local = _constants(_parsed()[file])
                required = len(function.args.args) - len(function.args.defaults)
                required -= (
                    1
                    if function.args.args[:1]
                    and function.args.args[0].arg in {"self", "cls"}
                    else 0
                )
                found[file, function.name] = _Def(
                    params,
                    frozenset(forwarded),
                    _defaults(function, local),
                    max(required, 0),
                    frozenset(a.arg for a in function.args.kwonlyargs),
                )
                changed = True
    return _by_name(found)


def _by_name(found: dict[tuple[str, str], _Def]) -> dict[str, list[_Def]]:
    by_name: dict[str, list[_Def]] = defaultdict(list)
    for (_file, name), definition in found.items():
        by_name[name].append(definition)
    return by_name


@cache
def _guard_names() -> frozenset[str]:
    """Names used as a value (``Depends(get_x)``), not called: they guard routes."""
    names: set[str] = set()
    for tree in _parsed().values():
        called = {
            id(node.func) for node in ast.walk(tree) if isinstance(node, ast.Call)
        }
        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and id(node) not in called:
                names.add(node.id)
    return frozenset(names)


class _CheckVisitor(ast.NodeVisitor):
    def __init__(self, file: str, local: dict[str, str]) -> None:
        self.file = file
        self.local = local
        self.scope: list[str] = []
        self.calls: list[Call] = []

    def visit_FunctionDef(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def _add(self, key: str | None) -> None:
        if key:
            self.calls.append((self.file, self.scope[-1], key))

    def visit_Call(self, node: ast.Call) -> None:
        name = _callee(node)
        if self.scope:  # module scope is a route alias, walked above
            if name in CHECKERS:
                for argument in [*node.args, *(k.value for k in node.keywords)]:
                    self._add(_key_of(argument, self.local))
            for definition in _derived().get(name, []):
                for parameter in definition.forwarded:
                    value = _bound(node, definition, parameter)
                    supplied = len(node.args) + len(node.keywords)
                    if value is not None:
                        self._add(_key_of(value, self.local))
                    elif supplied >= definition.required:
                        self._add(definition.defaults.get(parameter))
        self.generic_visit(node)


@cache
def _checked_calls() -> tuple[Call, ...]:
    calls: list[Call] = []
    for file, tree in _parsed().items():
        if file.endswith("/auth/policy.py"):
            continue  # defines the checkers
        visitor = _CheckVisitor(file, _constants(tree))
        visitor.visit(tree)
        calls.extend(visitor.calls)
    return tuple(sorted(set(calls)))


def _call_kind(function: str) -> str:
    """Kind of a check from its function's name; a read-named guard is not a read."""
    kind = _name_kind(function)
    if kind == READ and function in _guard_names():
        return UNCLASSIFIED_KIND
    return kind


def _service_kinds() -> dict[str, dict[str, list[str]]]:
    kinds: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
    for file, function, key in _checked_calls():
        kind = _call_kind(function)
        if kind != UNCLASSIFIED_KIND:
            kinds[key][kind].append(f"{file}:{function}")
    return kinds


def _combined_kinds() -> dict[str, tuple[str, ...]]:
    combined: dict[str, set[str]] = defaultdict(set)
    for source in (_kinds_by_key(), _service_kinds()):
        for key, by_kind in source.items():
            combined[key].update(_write_kinds(by_kind))
    return {key: tuple(sorted(found)) for key, found in combined.items()}


#: Keys that offend only once checks in code are merged with the route walk (kinds are
#: the merged set). May only shrink. Keys in ``KNOWN_MIXED`` stay there when a code check
#: adds nothing; if it adds a kind, the merged test below fails until the entry is fixed.
SERVICE_MIXED: dict[str, tuple[tuple[str, ...], str]] = {
    "absentee.report.create": (
        ("delete", "publish", "write"),
        "own-report lifecycle on one key: create and edit a draft, submit it, delete it",
    ),
    "bookings.listing.approve": (
        ("approve", "cancel"),
        "approve a listing and withdraw it (listing_review.py)",
    ),
    "cap.alert.cancel": (
        ("cancel", "publish"),
        "cancel_alert and the shared _publish helper both check it (cap/service.py)",
    ),
    "cap.alert.create": (
        ("publish", "write"),
        "create, duplicate and draft from a profile, plus issue_update (#3424 A3)",
    ),
    "cap.areas.manage": (
        ("delete", "write"),
        "predefined areas: create, update and delete (cap/admin_lists.py)",
    ),
    "hr.employment.manage": (
        ("delete", "write"),
        "create and edit employment, plus a staff photo removal check (#3424 D3)",
    ),
    "hr.payroll.prepare": (
        ("close", "delete", "publish", "write"),
        "prepare a period: create, edit, submit, close, remove a manual line (#3424)",
    ),
    "hr.staff.approve_registration": (
        ("approve", "write"),
        "approve a registration, and the add-staff permission check names it too",
    ),
    "stores.request": (
        ("publish", "write"),
        "own requisition lifecycle on one key: create, edit, submit",
    ),
    "user.activation.revoke": (
        ("cancel", "delete"),
        "revoke an activation link in code and delete it on a route: one undo pair",
    ),
    "leave.request.create.self": (
        ("delete", "publish", "write"),
        "own-request lifecycle on one key: draft, submit, delete",
    ),
    "payments.live.approve": (
        ("approve", "write"),
        "approves live merchant accounts and is also checked on a write in code",
    ),
    "roster.manage": (
        ("close", "delete", "publish", "write"),
        "create and import periods, publish, close, remove mappings (#3424 D4)",
    ),
    "roster.period.publish": (
        ("publish", "write"),
        "split from roster.manage, but import_roster_grid still checks it (#3424 D4)",
    ),
    "shift_swap.request.create.self": (
        ("delete", "publish", "write"),
        "own-request lifecycle on one key: draft, submit, delete",
    ),
    "status.report.create": (
        ("delete", "publish", "write"),
        "own-report lifecycle on one key: draft, submit, delete",
    ),
    "timesheet.submit.proxy": (
        ("publish", "write"),
        "create and submit a timesheet on someone's behalf",
    ),
    "timesheet.submit.self": (
        ("publish", "write"),
        "own-timesheet lifecycle on one key: draft, discard the draft, submit",
    ),
}

#: (file, function, key) whose function name says nothing about the action kind.
#: May only shrink: name the function so it classifies, or split the check.
GUARD = "guard helper, or a read-named function used as a dependency: callers decide"
READ_ONLY = "read-only preview, validation, check or self-read, no write behind it"
WORKFLOW = "workflow decision entry point: approves or rejects by the request's action"

UNCLASSIFIED: dict[Call, str] = {
    (
        "src/app_waitlists/router.py",
        "send_app_open",
        "app_waitlists.app_open.send",
    ): "send the app-open broadcast",
    ("src/approvals/router.py", "require_approver", "cap.alert.approve"): GUARD,
    ("src/approvals/router.py", "require_approver", "cap.alert.read"): GUARD,
    (
        "src/auth/access.py",
        "require_review_decider",
        "auth.access_reviews.decide",
    ): GUARD,
    ("src/auth/admin_service.py", "require_people_reader", "user.read.all"): GUARD,
    (
        "src/auth/assignments.py",
        "has_organisation_wide_hr_authority",
        "hr.employment.manage",
    ): GUARD,
    (
        "src/auth/assignments.py",
        "require_assignment_management",
        "user.roles.assign",
    ): GUARD,
    (
        "src/auth/onboarding.py",
        "resend_verification",
        "user.verification.resend",
    ): "resend a verification message",
    ("src/auth/onboarding.py", "status", "user.onboarding.read"): READ_ONLY,
    ("src/auth/org_roles.py", "assignable_roles", "auth.roles.read"): READ_ONLY,
    (
        "src/auth/routers/admin.py",
        "admin_change_username",
        "user.username.change",
    ): "change a username (a plain edit, own verb)",
    ("src/auth/sign_in_setup.py", "_in_scope", "user.sign_in_setup.issue"): GUARD,
    (
        "src/aviationmet/approval_source.py",
        "pending",
        "aviationmet.tafs.check",
    ): READ_ONLY,
    (
        "src/aviationmet/approval_source.py",
        "pending",
        "aviationmet.warnings.check",
    ): READ_ONLY,
    (
        "src/aviationmet/taf_router.py",
        "next_taf_window",
        "aviationmet.tafs.read",
    ): READ_ONLY,
    (
        "src/baseline/catalogue.py",
        "apply",
        "hr.catalogue.apply",
    ): "apply a catalogue: a write whose own key hr.catalogue.apply is already split",
    ("src/baseline/dependencies.py", "get_hr_setup_user", "hr.setup.manage"): GUARD,
    (
        "src/baseline/policy_guard.py",
        "require_to_weaken",
        "hr.approval_policy.weaken",
    ): GUARD,
    ("src/baseline/router.py", "preview_catalogue", "hr.setup.manage"): READ_ONLY,
    (
        "src/baseline/service.py",
        "offboard",
        "hr.staff.offboard",
    ): "offboard staff: a close-like action under its own split key hr.staff.offboard",
    (
        "src/baseline/staff_record.py",
        "record_for_organisation",
        "hr.staff.read",
    ): "read of a staff record for one organisation",
    ("src/billing/audit.py", "_billing_manager", "billing.manage"): GUARD,
    ("src/billing/dependencies.py", "get_billing_manager", "billing.manage"): GUARD,
    (
        "src/bookings/router.py",
        "_require_payment_key_for_deposit",
        "bookings.payment_settings.update",
    ): GUARD,
    (
        "src/bookings/router.py",
        "clear_provider_offer",
        "bookings.provider_offers.clear",
    ): "clear an offer: removal under the provider key (delete-like)",
    (
        "src/bookings/router.py",
        "refresh_external_calendar",
        "bookings.external_calendars.refresh",
    ): "refresh a feed: a sync, not a user edit",
    (
        "src/bookings/router.py",
        "reorder_gallery",
        "bookings.gallery.reorder",
    ): "reorder gallery photos (an edit)",
    (
        "src/bookings/router.py",
        "replace_working_hours",
        "bookings.hours.replace",
    ): "replace a provider's hours (an edit)",
    (
        "src/bookings/router.py",
        "rotate_calendar_feed",
        "bookings.calendar_feed.rotate",
    ): "rotate a feed token: its own kind (no rotate verb in the taxonomy)",
    (
        "src/cap/admin_lists.py",
        "rotate_webhook_secret",
        "cap.webhooks.manage",
    ): "rotate a secret: its own kind, still under cap.webhooks.manage (#3424 A5)",
    ("src/cap/approval_source.py", "pending", "cap.alert.approve"): READ_ONLY,
    ("src/cap/approval_source.py", "pending", "cap.alert.read"): READ_ONLY,
    (
        "src/cap/delivery.py",
        "retry_channel",
        "cap.delivery.retry",
    ): "retry one delivery channel of a published alert",
    (
        "src/cap/dissemination.py",
        "record_dissemination",
        "cap.dissemination.record",
    ): "record that an alert was disseminated",
    (
        "src/cap/dissemination.py",
        "record_post_event_review",
        "cap.postevent.record",
    ): "record a post-event review",
    (
        "src/cap/escalation.py",
        "escalate",
        "cap.alert.escalate",
    ): "escalate an alert: split as cap.alert.escalate (#3424 A3)",
    ("src/cap/escalation.py", "lookup", "cap.alert.read"): READ_ONLY,
    ("src/cap/ibf_suggest.py", "require_access", "cap.alert.read"): GUARD,
    (
        "src/cap/service.py",
        "record_review",
        "cap.alert.review",
    ): "record an alert review (#3424 A2)",
    ("src/cap/service.py", "validate_alert", "cap.alert.read"): READ_ONLY,
    (
        "src/dependencies.py",
        "get_current_mfa_sign_in_setup_issuer",
        "user.sign_in_setup.issue",
    ): GUARD,
    ("src/dependencies.py", "get_current_role_assigner", "user.roles.assign"): GUARD,
    ("src/dependencies.py", "is_user_manager", "user.manage"): GUARD,
    ("src/eregister/router.py", "_require_register_access", "eregister.observe"): GUARD,
    (
        "src/eregister/router.py",
        "correct_register_observation",
        "eregister.observations.correct",
    ): "eRegister correct (#3424 B4)",
    (
        "src/eregister/router.py",
        "email_register_observation",
        "eregister.observations.email",
    ): "eRegister email send (#3424 B5)",
    (
        "src/eregister/router.py",
        "override_register_observation_bufr",
        "eregister.bufr.override",
    ): "eRegister BUFR override (#3424 B3)",
    (
        "src/eregister/router.py",
        "recover_missing_hour",
        "eregister.missing_hours.recover",
    ): "eRegister recover a missing hour",
    (
        "src/eregister/router.py",
        "review_register_day",
        "eregister.days.review",
    ): "eRegister day review (#3424 B3)",
    (
        "src/eregister/router.py",
        "review_register_observation",
        "eregister.observations.review",
    ): "eRegister review (#3424 B4)",
    (
        "src/events/dependencies.py",
        "require_moderation_reader",
        "events.moderate",
    ): GUARD,
    ("src/events/dependencies.py", "require_moderator", "events.moderate"): GUARD,
    (
        "src/events/dependencies.py",
        "require_organiser",
        "events.organiser.manage",
    ): GUARD,
    ("src/events/service/scan_jobs.py", "open_refusal", "events.door.scan"): READ_ONLY,
    ("src/feature_flags/audit.py", "_flag_manager", "feature_flags.flags.read"): GUARD,
    ("src/gmspro/access.py", "get_gmspro_reader", "gmsdash.guidance.view"): GUARD,
    (
        "src/hr/absentee/service.py",
        "preview_absentee_report_pdf",
        "absentee.report.create",
    ): READ_ONLY,
    (
        "src/hr/absentee/service.py",
        "validate_absentee_report",
        "absentee.report.create",
    ): READ_ONLY,
    (
        "src/hr/attendance/clock_service.py",
        "_require_sites_manage",
        "attendance.sites.manage",
    ): GUARD,
    (
        "src/hr/attendance/clock_service.py",
        "_require_sites_manage",
        "roster.manage",
    ): GUARD,
    (
        "src/hr/attendance/clock_service.py",
        "clock_checked",
        "timesheet.submit.self",
    ): "clock a punch in or out for oneself",
    (
        "src/hr/attendance/clock_service.py",
        "rotate_site",
        "attendance.sites.manage",
    ): "rotate a clock site code: its own kind",
    (
        "src/hr/attendance/service.py",
        "week_rows",
        "timesheet.read.department",
    ): READ_ONLY,
    (
        "src/hr/attendance/terminal_service.py",
        "_require_proxy",
        "timesheet.submit.proxy",
    ): GUARD,
    (
        "src/hr/attendance/terminal_service.py",
        "_require_roster_manage",
        "attendance.terminals.manage",
    ): GUARD,
    (
        "src/hr/attendance/terminal_service.py",
        "_require_roster_manage",
        "roster.manage",
    ): GUARD,
    ("src/hr/audit.py", "_organisation_admin", "hr.organisations.update"): GUARD,
    (
        "src/hr/audit.py",
        "register",
        "calendar.view",
    ): "register a calendar feed under a view key (a read of shared data)",
    (
        "src/hr/dailystatus/service.py",
        "staffing_for_shift",
        "status.report.create",
    ): READ_ONLY,
    (
        "src/hr/dailystatus/service.py",
        "validate_payload",
        "status.report.create",
    ): READ_ONLY,
    (
        "src/hr/exchange/service.py",
        "action_shift_swap_request",
        "shift_swap.request.action",
    ): WORKFLOW,
    (
        "src/hr/exchange/service.py",
        "preview_shift_swap_pdf",
        "shift_swap.request.create.self",
    ): READ_ONLY,
    ("src/hr/exchange/swap_rules.py", "check_swap_rules", "roster.view"): READ_ONLY,
    (
        "src/hr/leave/service.py",
        "action_leave_request",
        "leave.request.action",
    ): WORKFLOW,
    (
        "src/hr/leave/service.py",
        "preview_leave_request_pdf",
        "leave.request.create.self",
    ): READ_ONLY,
    (
        "src/hr/leave/service.py",
        "working_days_between",
        "leave.request.create.self",
    ): READ_ONLY,
    (
        "src/hr/notifications.py",
        "pending_approvers",
        "workflow.instance.action",
    ): READ_ONLY,
    (
        "src/hr/organisations.py",
        "rename_organisation",
        "hr.organisations.update",
    ): "rename an HR organisation (a plain edit)",
    (
        "src/hr/parking/service.py",
        "validate_subject",
        "parking.permit.create",
    ): READ_ONLY,
    (
        "src/hr/payroll/deductions.py",
        "_require_reader",
        "hr.payroll.tables.confirm",
    ): GUARD,
    (
        "src/hr/payroll/deductions.py",
        "_require_writer",
        "hr.payroll.rates.manage",
    ): GUARD,
    (
        "src/hr/payroll/deductions.py",
        "confirm_my_deduction",
        "hr.payroll.read.self",
    ): "staff confirm their own payroll deduction",
    (
        "src/hr/payroll/deductions.py",
        "my_deductions",
        "hr.payroll.read.self",
    ): READ_ONLY,
    (
        "src/hr/payroll/deductions.py",
        "pay_summary",
        "hr.payroll.read.amounts",
    ): READ_ONLY,
    (
        "src/hr/payroll/deductions.py",
        "refresh_table_state",
        "hr.payroll.read.amounts",
    ): "recompute payroll table state (a write by the system)",
    ("src/hr/payroll/gross.py", "_require_reader", "hr.payroll.rates.manage"): GUARD,
    ("src/hr/payroll/gross.py", "_require_reader", "hr.payroll.read.amounts"): GUARD,
    ("src/hr/payroll/payslips.py", "_issued", "hr.payroll.export"): GUARD,
    ("src/hr/payroll/payslips.py", "my_payslips", "hr.payroll.read.self"): READ_ONLY,
    (
        "src/hr/payroll/payslips.py",
        "period_payslips",
        "hr.payroll.read.amounts",
    ): READ_ONLY,
    (
        "src/hr/payroll/payslips.py",
        "readable_payslip",
        "hr.payroll.read.amounts",
    ): READ_ONLY,
    (
        "src/hr/payroll/payslips.py",
        "readable_payslip",
        "hr.payroll.read.self",
    ): READ_ONLY,
    ("src/hr/payroll/service.py", "allowed_actions", "hr.payroll.export"): GUARD,
    ("src/hr/payroll/service.py", "allowed_actions", "hr.payroll.prepare"): GUARD,
    (
        "src/hr/payroll/service.py",
        "compute",
        "hr.payroll.prepare",
    ): "compute a payroll period (a write under prepare)",
    (
        "src/hr/roster/router.py",
        "bulk_assignments",
        "roster.manage",
    ): "bulk upsert of roster assignments (a write)",
    (
        "src/hr/roster/rule_service.py",
        "_require_department_rules_scope",
        "roster.rules.manage",
    ): GUARD,
    ("src/hr/roster/rule_service.py", "check_period_rules", "roster.view"): READ_ONLY,
    ("src/hr/roster/service.py", "can_manage_roster_drafts", "roster.manage"): GUARD,
    (
        "src/hr/roster/service.py",
        "require_global_roster_manage",
        "roster.manage",
    ): GUARD,
    ("src/hr/roster/service.py", "validate_roster_csv", "roster.import"): READ_ONLY,
    ("src/hr/roster/service.py", "validate_roster_grid", "roster.manage"): READ_ONLY,
    (
        "src/hr/routers/profile.py",
        "rename_organisation",
        "hr.organisations.update",
    ): "rename an HR organisation (a plain edit)",
    (
        "src/hr/timesheet/service.py",
        "prefill_from_roster",
        "timesheet.submit.self",
    ): READ_ONLY,
    (
        "src/hr/workflow/service.py",
        "_is_actor_allowed_for_step",
        "workflow.instance.action",
    ): GUARD,
    (
        "src/hr/workflow/service.py",
        "apply_workflow_action",
        "leave.request.action",
    ): WORKFLOW,
    (
        "src/hr/workflow/service.py",
        "apply_workflow_action",
        "shift_swap.request.action",
    ): WORKFLOW,
    (
        "src/hr/workflow/service.py",
        "apply_workflow_action",
        "timesheet.approve",
    ): WORKFLOW,
    (
        "src/hr/workflow/service.py",
        "apply_workflow_action",
        "workflow.instance.action",
    ): WORKFLOW,
    ("src/incidents/record_links.py", "_resolve", "incidents.incidents.read"): GUARD,
    ("src/incidents/router.py", "_can_private", "incidents.incidents.private"): GUARD,
    ("src/janitorial/access.py", "access", "janitorial.catalogue.manage"): GUARD,
    ("src/janitorial/access.py", "access", "janitorial.scope.manage"): GUARD,
    ("src/janitorial/access.py", "access", "janitorial.shifts.manage"): GUARD,
    ("src/janitorial/access.py", "access", "janitorial.staff.manage"): GUARD,
    ("src/janitorial/access.py", "access", "janitorial.view"): GUARD,
    ("src/janitorial/access.py", "all_buildings", "janitorial.scope.manage"): READ_ONLY,
    (
        "src/janitorial/access.py",
        "require_catalogue",
        "janitorial.catalogue.manage",
    ): GUARD,
    (
        "src/janitorial/access.py",
        "require_scope_admin",
        "janitorial.scope.manage",
    ): GUARD,
    ("src/janitorial/access.py", "require_shifts", "janitorial.shifts.manage"): GUARD,
    ("src/janitorial/access.py", "require_staff", "janitorial.staff.manage"): GUARD,
    (
        "src/janitorial/work/problems.py",
        "visit_photo_link",
        "janitorial.visit_photos.open",
    ): READ_ONLY,
    ("src/janitorial/work/service.py", "cleaner", "janitorial.work"): GUARD,
    (
        "src/models_guidance/dependencies.py",
        "get_guidance_caller",
        "gmsdash.guidance.view",
    ): GUARD,
    (
        "src/models_guidance/dependencies.py",
        "get_reviewer",
        "gmsdash.access.review",
    ): GUARD,
    (
        "src/nhc/router.py",
        "point",
        "nhc.points.sample",
    ): "sample a point: a create under the NHC key",
    (
        "src/nhc/router.py",
        "pull",
        "nhc.pulls.create",
    ): "pull a forecast product: a create under the NHC key",
    (
        "src/notifications/janitorial_handlers.py",
        "on_problem_reported",
        "janitorial.shifts.manage",
    ): "event hook run when a problem is reported (a write by the system)",
    (
        "src/notifications/notices.py",
        "send_notice",
        "notifications.notice.send",
    ): "send a notice to subscribers",
    ("src/notifications/service.py", "_require_manage", "notifications.manage"): GUARD,
    ("src/opslog/router.py", "_can_private", "opslog.entries.private"): GUARD,
    ("src/opslog/summary.py", "_readers", "opslog.entries.read"): GUARD,
    ("src/organisations/team.py", "my_capabilities", "events.door.scan"): READ_ONLY,
    ("src/rewards/audit.py", "_program_manager", "rewards.manage"): GUARD,
    ("src/rewards/audit.py", "_rewards_manager", "rewards.manage"): GUARD,
    ("src/rewards/dependencies.py", "get_rewards_manager", "rewards.manage"): GUARD,
    ("src/stores/access.py", "has_organisation_wide_manage", "stores.manage"): GUARD,
    ("src/stores/audit.py", "check", "stores.view"): READ_ONLY,
    ("src/stores/service.py", "_authority", "stores.manage"): GUARD,
    ("src/stores/service.py", "_load", "stores.view"): GUARD,
    (
        "src/subscriptions/router.py",
        "send_newsletter_test",
        "newsletter.send_test",
    ): "send a test newsletter to the caller",
    (
        "src/ticketing/dependencies.py",
        "require_ticketing_admin",
        "ticketing.manage",
    ): GUARD,
    (
        "src/ticketing/dependencies.py",
        "require_ticketing_grant_admin",
        "ticketing.manage",
    ): GUARD,
    (
        "src/transport/timetable/service.py",
        "_require_manage",
        "transport.timetable.manage",
    ): GUARD,
    (
        "src/transport/timetable/service.py",
        "access",
        "transport.timetable.manage",
    ): GUARD,
    (
        "src/transport/timetable/service.py",
        "access",
        "transport.timetable.publish",
    ): GUARD,
    ("src/transport/timetable/service.py", "access", "transport.view"): GUARD,
    ("src/wxproducts/router.py", "preview_product", "hr.setup.manage"): READ_ONLY,
}


def test_the_code_scan_finds_checks_and_every_kind() -> None:
    kinds = _service_kinds()
    assert len(_checked_calls()) > 150
    seen = {kind for by_kind in kinds.values() for kind in by_kind}
    assert seen >= {READ, "write", "delete", "approve", "publish", "cancel", "close"}


def test_name_kind_taxonomy() -> None:
    assert _name_kind("create_roster_period") == "write"
    assert _name_kind("_publish") == "publish"
    assert _name_kind("delete_draft_timesheet") == "write"  # own draft
    assert _name_kind("delete_leave_request") == "delete"
    assert _name_kind("close_roster_period") == "close"
    assert _name_kind("list_things") == READ
    assert _name_kind("validate_roster_grid") == UNCLASSIFIED_KIND


def test_a_key_checked_in_code_guards_one_kind_of_write() -> None:
    """Routes and code checks merged per key: a key outside both allow-lists covers at
    most one non-read kind."""
    offenders = {
        key: found
        for key, found in _combined_kinds().items()
        if len(found) > 1 and key not in KNOWN_MIXED and key not in SERVICE_MIXED
    }
    assert offenders == {}, (
        "Keys guarding more than one kind of action (split them, never list them):\n"
        + "\n".join(f"{key}: {found}" for key, found in sorted(offenders.items()))
    )


def test_service_mixed_keys_still_offend_and_have_not_grown() -> None:
    combined = _combined_kinds()
    problems = []
    for key, (listed, reason) in sorted(SERVICE_MIXED.items()):
        current = combined.get(key, ())
        if not reason.strip():
            problems.append(f"{key}: no reason")
        if key in KNOWN_MIXED:
            problems.append(f"{key}: listed twice; keep it in KNOWN_MIXED only")
        if len(current) <= 1:
            problems.append(f"{key}: no longer mixed ({current}); delete the entry")
        elif current != listed:
            problems.append(
                f"{key}: now covers {current}, listed {listed}; "
                "update only if it shrank, never to add a kind"
            )
    for key, (listed, _reason) in sorted(KNOWN_MIXED.items()):
        merged = _combined_kinds().get(key, ())
        if merged != listed:
            problems.append(
                f"{key}: a check in code changed its kinds to {merged}, listed {listed}"
            )
    assert problems == [], "\n".join(problems)


def test_unclassified_checks_are_listed_and_still_exist() -> None:
    present = {
        call for call in _checked_calls() if _call_kind(call[1]) == UNCLASSIFIED_KIND
    }
    missing = sorted(present - set(UNCLASSIFIED))
    stale = sorted(set(UNCLASSIFIED) - present)
    assert missing == [], (
        "Checks in a function whose name does not say what it does; rename it with an "
        "action verb, or list it with a reason:\n" + "\n".join(map(str, missing))
    )
    assert stale == [], "Listed checks that are gone or now classify, delete:\n" + (
        "\n".join(map(str, stale))
    )
    assert all(reason.strip() for reason in UNCLASSIFIED.values())


def test_unknown_post_segments_are_listed_and_still_exist() -> None:
    present = set(_unknown_post_segments())
    missing = sorted(present - set(UNKNOWN_POST_SEGMENTS))
    stale = sorted(set(UNKNOWN_POST_SEGMENTS) - present)
    assert missing == [], (
        "POST segments after an item id that the taxonomy does not know; add the verb "
        "to POST_VERBS with its kind, or list it with a reason:\n" + "\n".join(missing)
    )
    assert stale == [], "Listed segments that are gone or now classified, delete:\n" + (
        "\n".join(stale)
    )
