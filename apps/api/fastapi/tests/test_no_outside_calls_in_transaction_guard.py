"""No call to an outside service while a database transaction may be open (#2842).

A request or job that waits for Stripe, S3, Resend, Cloudflare or another host while a
transaction is open holds a pool connection and any row locks for the whole wait (#2596).
The rule is in ``src/db_io.py``: read, ``await end_transaction(session)``, call, then write
in a short second transaction.

This test reads the source. For every function that has a database session (a parameter
named ``session``, ``db`` or ``db_session``, or one annotated ``AsyncSession`` or
``SessionDep``) it looks for calls that reach an outside service (``OUTSIDE``: the storage
service, email, the payment providers, the billing gateway, signed webhook and push sends,
Turnstile and the breached-password check, CAP document fetches, a client's HTTP verbs).
Each must be preceded, on an earlier line of the same function, by ``end_transaction``,
``release_before_streaming``, ``commit`` or ``rollback``. ``check_turnstile``,
``require_turnstile`` and ``refuse_if_breached`` end the transaction themselves when given
``session=``. A place that cannot follow the rule is listed in ``EXCEPTIONS`` with its
reason, and the same reason is written in the ``AGENTS.md`` of its domain (this test
checks that, word for word).

A function nested in one with a session is looked at too when it uses that session, and
the release has to stand inside it (an earlier ender in the outer function does not count:
the nested one may run later).

It is a heuristic on names: a helper that hides the call is not seen, and a function
without a session is not looked at. Any earlier ender line counts as the release, even on
another branch. The stricter rule "the last call that touches the session before the
outside call must be the ender" was tried (Dec 2026): it found 4 more places, all false
alarms (an early-return branch that reads the row, a loop whose batch commits in a helper),
so the present rule stays. It finds the next obvious one, not every one.
"""

import ast
from collections.abc import Iterator
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src"

STORAGE = {"put_object", "get_object", "delete_object", "head_object"}
EMAIL = {"run_send"}
#: Called on the payment provider (``provider.refund``): another object's ``refund``
#: (a request field) is not one.
PROVIDERS = {"create_payment", "refund", "list_refunds"}
PROVIDER_OBJECTS = {"provider", "_provider"}
#: Called on the gateway (``gateway.create_...``): the service functions of the same name
#: already end the transaction.
GATEWAY_OBJECTS = {"gateway", "_gateway"}
BILLING_GATEWAY = {
    "create_subscription_checkout",
    "create_app_subscription_checkout",
    "get_app_subscription_checkout",
    "expire_app_subscription_checkout",
    "sync_extra_login_quantity",
    "create_billing_portal_session",
}
SENDS = {"send", "post_pinned", "fetch_pinned", "send_ping", "webpush", "_siteverify"}
#: ``_read_import`` has no session and fetches a CAP document: its callers have one.
FETCHES = {"_fetch_document", "_read_import", "fetch_cams", "fetch_marine"}
#: End the transaction themselves when given ``session=``.
SELF_ENDING = {"check_turnstile", "require_turnstile", "refuse_if_breached"}
HTTP_VERBS = {"get", "post", "put", "patch", "delete", "head", "request", "stream"}
HTTP_CLIENTS = {"client", "http_client"}
OUTSIDE = STORAGE | EMAIL | PROVIDERS | BILLING_GATEWAY | SENDS | FETCHES | SELF_ENDING
ENDERS = {"end_transaction", "release_before_streaming", "commit", "rollback"}
SESSION_NAMES = {"session", "db", "db_session"}
SESSION_TYPES = ("AsyncSession", "SessionDep")


def _tail(node: ast.AST) -> str | None:
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    return None


def _session_params(fn: ast.FunctionDef | ast.AsyncFunctionDef) -> set[str]:
    args = fn.args
    names: set[str] = set()
    for arg in [*args.posonlyargs, *args.args, *args.kwonlyargs]:
        if arg.arg in SESSION_NAMES or (
            arg.annotation is not None
            and any(kind in ast.unparse(arg.annotation) for kind in SESSION_TYPES)
        ):
            names.add(arg.arg)
    return names


def _own_nodes(fn: ast.FunctionDef | ast.AsyncFunctionDef) -> Iterator[ast.AST]:
    """The function's own nodes, not those of functions nested in it."""
    skipped = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
    stack: list[ast.AST] = [n for n in fn.body if not isinstance(n, skipped)]
    while stack:
        node = stack.pop()
        yield node
        for child in ast.iter_child_nodes(node):
            if not isinstance(child, skipped):
                stack.append(child)


def _scanned(
    fn: ast.FunctionDef | ast.AsyncFunctionDef, outer: frozenset[str]
) -> Iterator[tuple[ast.FunctionDef | ast.AsyncFunctionDef, frozenset[str]]]:
    """Each function to look at with the session names it can reach: its own parameters
    and, for a function nested in one, the names of the function around it that it uses.
    A nested function that never touches that session is not looked at."""
    names = frozenset(_session_params(fn)) | outer
    uses_outer = any(isinstance(n, ast.Name) and n.id in outer for n in ast.walk(fn))
    if _session_params(fn) or uses_outer:
        yield fn, names
    for node in ast.walk(fn):
        if (
            node is not fn
            and isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            and _is_direct_child(fn, node)
        ):
            yield from _scanned(node, names)


def _is_direct_child(parent: ast.AST, child: ast.AST) -> bool:
    stack = list(ast.iter_child_nodes(parent))
    while stack:
        node = stack.pop()
        if node is child:
            return True
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            stack.extend(ast.iter_child_nodes(node))
    return False


def _outside_label(node: ast.AST) -> str | None:
    """What this node reaches, or None. Passing ``storage_service.put_object`` to
    ``run_in_threadpool`` counts, as does calling it."""
    if isinstance(node, ast.Attribute) and node.attr in OUTSIDE - SELF_ENDING:
        owner = _tail(node.value)
        if node.attr in PROVIDERS and owner not in PROVIDER_OBJECTS:
            return None
        if node.attr in BILLING_GATEWAY and owner not in GATEWAY_OBJECTS:
            return None
        return node.attr
    if isinstance(node, ast.Call):
        name = _tail(node.func)
        if name in SELF_ENDING:
            return None if any(k.arg == "session" for k in node.keywords) else name
        if isinstance(node.func, ast.Name) and name in OUTSIDE:
            return name
        if (
            isinstance(node.func, ast.Attribute)
            and name in HTTP_VERBS
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id in HTTP_CLIENTS
        ):
            return f"{node.func.value.id}.{name}"
    return None


def findings_in(source: str) -> set[tuple[str, str]]:
    """``(function name, label)`` of each outside call with no earlier ender."""
    found: set[tuple[str, str]] = set()
    seen: set[int] = set()
    for top in ast.walk(ast.parse(source)):
        if not isinstance(top, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for fn, _names in _scanned(top, frozenset()):
            if id(fn) in seen:
                continue
            seen.add(id(fn))
            nodes = list(_own_nodes(fn))
            ends = [
                node.lineno
                for node in nodes
                if isinstance(node, ast.Call) and _tail(node.func) in ENDERS
            ]
            for node in nodes:
                label = _outside_label(node)
                if label and not any(line < node.lineno for line in ends):
                    found.add((fn.name, label))
    return found


#: ``"path::function"`` -> the reason, written in the same words in the domain's
#: ``AGENTS.md`` (the second item is that domain folder).
EXCEPTIONS: dict[str, tuple[str, str]] = {
    "notifications/dispatch.py::send_outbound_row": (
        "notifications",
        "Email through the platform outbox: the handler runs inside the outbox row's "
        "transaction, whose row lock is the claim, and Resend gets the same idempotency "
        "key on each try. Before the first try of ordinary or account mail, the runner "
        "saves a cutoff of at most 23 hours if the mail could otherwise wait longer. It "
        "then claims the row again and runs the handler.",
    ),
    "notifications/dispatch.py::_deliver": (
        "notifications",
        "Legacy notification email drain: the FOR UPDATE SKIP LOCKED row is the claim, "
        "and a new claim state would need a migration. Goes with the legacy drain once "
        "its backlog count stays 0 (docs/api/worker-reference.md).",
    ),
    "notifications/dispatch.py::_deliver_outbound": (
        "notifications",
        "Legacy outbound email drain: the FOR UPDATE SKIP LOCKED row is the claim, and "
        "a new claim state would need a migration. Goes with the legacy drain once its "
        "backlog count stays 0 (docs/api/worker-reference.md).",
    ),
    "cases/photo_discard.py::discard": (
        "cases",
        "The cases.photo_discard outbox handler deletes one stored photo inside the "
        "outbox row's transaction, whose row lock is the claim; it touches no other "
        "row, and deleting twice does no harm. Ending the transaction needs the "
        "outbox to allow a handler to commit part-way (not built).",
    ),
    "webhooks_out/delivery.py::deliver": (
        "webhooks_out",
        "The webhook.deliver outbox handler holds the endpoint row lock (FOR UPDATE) and the outbox row's transaction while it sends, as the mail outbox does: the lock is the claim, and the failure record is committed before the handler raises. Ending the transaction needs the outbox to allow a handler to commit part-way (not built).",
    ),
    "storage/uploads.py::copy_to_purpose": (
        "storage",
        "Runs only in the `workorders.copy_photo` outbox handler: the lock on the outbox row is the claim and no other row is locked while storage works, each storage call ends within `COPY_CALL_SECONDS`, and a repeat writes the same object. "
        "Ending the transaction needs the outbox to allow a handler to commit part-way (not built).",
    ),
    "storage/uploads.py::discard_copy": (
        "storage",
        "Runs only in the `workorders.discard_photo_copy` outbox handler: the only other row it locks is the ended outbox row of the copy, so that nobody starts the copy again while its object is deleted, "
        "each storage call ends within `COPY_CALL_SECONDS`, and a repeat deletes nothing more.",
    ),
    "payments/service.py::create_intent": (
        "payments",
        "Payments are parked: the callers own the transaction (savepoints, the outbox "
        "handler, run_idempotent), so the provider call needs the prepare, send and "
        "settle design in the issue (#2842), not a commit here.",
    ),
    "payments/service.py::refund_intent": (
        "payments",
        "Payments are parked: the callers own the transaction (savepoints, the outbox "
        "handler, run_idempotent), so the provider call needs the prepare, send and "
        "settle design in the issue (#2842), not a commit here.",
    ),
    "payments/service.py::_adopt_provider_refund": (
        "payments",
        "Payments are parked: the provider listing runs under the intent lock inside "
        "refund_intent and moves into its send step with it (#2842).",
    ),
}


def _all_findings() -> dict[str, set[tuple[str, str]]]:
    result: dict[str, set[tuple[str, str]]] = {}
    for path in sorted(SRC.rglob("*.py")):
        found = findings_in(path.read_text(encoding="utf-8"))
        if found:
            result[path.relative_to(SRC).as_posix()] = found
    return result


def test_no_function_calls_an_outside_service_with_a_transaction_open() -> None:
    unexplained = sorted(
        f"{path}::{name} ({label})"
        for path, found in _all_findings().items()
        for name, label in found
        if f"{path}::{name}" not in EXCEPTIONS
    )
    assert not unexplained, (
        "A call to an outside service with the transaction possibly open (#2842): "
        + "; ".join(unexplained)
        + ". Read the module docstring: call `await end_transaction(session)` first "
        "(src/db_io.py), or list the place in EXCEPTIONS and the domain's AGENTS.md "
        "with the reason."
    )


def test_the_exceptions_are_all_still_needed() -> None:
    present = {
        f"{path}::{name}"
        for path, found in _all_findings().items()
        for name, _ in found
    }
    stale = sorted(set(EXCEPTIONS) - present)
    assert not stale, "Remove from EXCEPTIONS: " + ", ".join(stale)


def _users_of(function: str) -> set[str]:
    """Every function under ``src`` that names ``function``, and ``path::<module>``
    for a use outside a function (an import under another name, a table)."""
    found: set[str] = set()
    for path in SRC.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if function not in text:
            continue
        where = path.relative_to(SRC).as_posix()
        stack: list[tuple[ast.AST, str]] = [(ast.parse(text), "<module>")]
        while stack:
            node, inside = stack.pop()
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                inside = node.name
            named = isinstance(node, ast.alias) and node.name == function
            if named or _tail(node) == function:
                found.add(f"{where}::{inside}")
            stack.extend((child, inside) for child in ast.iter_child_nodes(node))
    return found


def test_the_photo_copy_is_used_by_its_outbox_handler_only() -> None:
    """Its exception holds for that handler, not for a request that would call it."""
    assert _users_of("copy_to_purpose") == {"workorders/photos.py::copy_photo"}
    assert _users_of("discard_copy") == {"workorders/photos.py::discard_copy"}


#: A domain whose reasons live in a reference document, not its ``AGENTS.md`` (size).
REASONS_IN = {
    "cases": "docs/api/worker-reference.md",
    "notifications": "docs/api/worker-reference.md",
}


def _reasons_file(domain: str) -> Path:
    if domain in REASONS_IN:
        return Path(__file__).resolve().parents[4] / REASONS_IN[domain]
    return SRC / domain / "AGENTS.md"


@pytest.mark.parametrize(("key", "entry"), sorted(EXCEPTIONS.items()))
def test_every_exception_reason_is_in_its_domains_agents_file(
    key: str, entry: tuple[str, str]
) -> None:
    domain, reason = entry
    text = _reasons_file(domain).read_text(encoding="utf-8")
    flat = " ".join(text.split())
    assert reason in flat, f"{key}: write this reason in {_reasons_file(domain)}"


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        (
            "async def f(session):\n    await storage_service.put_object('k', b'')\n",
            {("f", "put_object")},
        ),
        (
            "async def f(session):\n    await run_in_threadpool(storage_service.put_object, 'k')\n",
            {("f", "put_object")},
        ),
        (
            "async def f(session):\n    await end_transaction(session)\n    await run_send(s)\n",
            set(),
        ),
        (
            "async def f(session):\n    await session.commit()\n    await client.post('u')\n",
            set(),
        ),
        ("async def f(session):\n    await client.post('u')\n", {("f", "client.post")}),
        (
            "async def f(session):\n    await check_turnstile(r, t)\n",
            {("f", "check_turnstile")},
        ),
        (
            "async def f(session):\n    await check_turnstile(r, t, session=session)\n",
            set(),
        ),
        ("async def f():\n    await run_send(s)\n", set()),
        (
            "async def f(session):\n    async def g():\n        await run_send(s)\n",
            set(),
        ),
        # A nested function that uses the session around it is looked at like any other.
        (
            "async def f(session):\n    async def g():\n        await session.get(1)\n"
            "        await check_turnstile(r, t)\n",
            {("g", "check_turnstile")},
        ),
        (
            "async def f(session):\n    await end_transaction(session)\n"
            "    async def g():\n        await session.get(1)\n        await run_send(s)\n",
            {("g", "run_send")},
        ),
        (
            "async def f(session):\n    async def g():\n        await session.get(1)\n"
            "        await end_transaction(session)\n        await run_send(s)\n",
            set(),
        ),
        (
            "async def f(session):\n    await run_send(s)\n    await end_transaction(session)\n",
            {("f", "run_send")},
        ),
    ],
)
def test_the_scan_finds_what_it_should(
    source: str, expected: set[tuple[str, str]]
) -> None:
    assert findings_in(source) == expected


#: Names that are imported from a package, not defined under ``src``.
IMPORTED_NAMES = {"webpush"}


def test_every_name_in_the_lists_is_a_function_under_src() -> None:
    """A misspelt name watches nothing (``pinned_post`` was once listed for
    ``post_pinned``). Each name the guard looks for must be defined somewhere."""
    defined: set[str] = set()
    for path in SRC.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                defined.add(node.name)
    listed = (
        STORAGE | EMAIL | PROVIDERS | BILLING_GATEWAY | SENDS | FETCHES | SELF_ENDING
    ) - IMPORTED_NAMES
    assert not (listed - defined), sorted(listed - defined)
