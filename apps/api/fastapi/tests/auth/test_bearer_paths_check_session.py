"""Every bearer-token path checks that the token's session is still live.

Access tokens carry the id of the session they were minted from (``sid``).
``require_live_token_session`` refuses a token whose session was signed out,
revoked, replaced or deleted. A new dependency that authenticates a user from a
bearer token and forgets that call would let a token keep working after logout
for its whole lifetime (the 28 Nov 2026 break-test finding), so this test reads
the source and fails on any such function.

A function resolves a user from a token when it calls ``get_authenticated_user``,
or when it reads token claims (``jwt.decode``,
``decode_bearer``, ``_token_user_id``, ``TokenPayload``) and loads ``User``
itself. Each such function must call ``require_live_token_session`` in its own
body; a call inside a nested helper does not count. The exemptions
below authenticate from something other than a bearer JWT; each states why.
"""

import ast
from pathlib import Path

SRC = Path(__file__).resolve().parents[2] / "src"
CHECK = "require_live_token_session"
#: Calls that resolve a signed-in user without checking the token's session.
#: (``user_for_app`` runs the check itself and is held to it below, because it
#: reads token claims and loads ``User``.) The check is branch-blind on purpose:
#: a function that calls a resolver must call the check itself, even if another
#: branch goes through ``user_for_app``.
RESOLVERS = {"get_authenticated_user"}
#: Calls that read a bearer JWT's claims.
TOKEN_READERS = {"decode", "decode_bearer", "_token_user_id", "TokenPayload"}

#: (module path relative to src, function name) -> why it needs no sid check.
EXEMPT = {
    ("dependencies.py", "get_authenticated_user"): "the resolver itself",
    (
        "auth/browser.py",
        "get_cookie_user",
    ): "cookie path: it loads the live session row by its secret "
    "(get_active_session_by_secret), so a revoked session is already refused",
}


def _own_nodes(function: ast.AST) -> list[ast.AST]:
    """The nodes of ``function`` itself, not of functions or classes nested in it."""
    nodes: list[ast.AST] = []
    stack = list(ast.iter_child_nodes(function))
    while stack:
        node = stack.pop()
        if isinstance(
            node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)
        ):
            continue
        nodes.append(node)
        stack.extend(ast.iter_child_nodes(node))
    return nodes


def _calls(function: ast.AST) -> set[str]:
    names = set()
    for node in _own_nodes(function):
        if isinstance(node, ast.Call):
            target = node.func
            if isinstance(target, ast.Name):
                names.add(target.id)
            elif isinstance(target, ast.Attribute):
                names.add(target.attr)
    return names


def _loads_user(function: ast.AST) -> bool:
    """Reads the ``User`` model directly (``select(User)``, ``session.get(User, …)``)."""
    for node in _own_nodes(function):
        if isinstance(node, ast.Call) and any(
            isinstance(arg, ast.Name) and arg.id == "User" for arg in node.args
        ):
            return True
    return False


def _resolves_from_token(function: ast.AST) -> bool:
    calls = _calls(function)
    if calls & RESOLVERS:
        return True
    return bool(calls & TOKEN_READERS) and _loads_user(function)


def _functions() -> list[tuple[str, ast.AsyncFunctionDef | ast.FunctionDef]]:
    found = []
    for path in sorted(SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        relative = path.relative_to(SRC).as_posix()
        for node in ast.walk(tree):
            if isinstance(node, (ast.AsyncFunctionDef, ast.FunctionDef)):
                found.append((relative, node))
    return found


def test_every_user_resolver_checks_the_token_session() -> None:
    missing = []
    for module, function in _functions():
        if (module, function.name) in EXEMPT:
            continue
        if _resolves_from_token(function) and CHECK not in _calls(function):
            missing.append(f"{module}:{function.lineno} {function.name}")
    assert not missing, (
        "These functions resolve a user without calling "
        f"{CHECK}; add the call before the user lookup, or add an exemption "
        "with its reason:\n" + "\n".join(missing)
    )


def test_exemptions_still_exist() -> None:
    """An exemption for a function that was renamed or removed is stale."""
    present = {(module, function.name) for module, function in _functions()}
    stale = sorted(
        f"{module} {name}" for module, name in EXEMPT if (module, name) not in present
    )
    assert not stale, f"Remove stale exemptions: {stale}"


#: The one function in ``src`` allowed to call ``create_access_token`` (#2184). It
#: requires a persisted session and always sets ``sid``, so a token minted through it
#: can be revoked. A direct call elsewhere mints a token no sign-out can end.
MINTER = ("auth/sessions.py", "issue_access_token_for_user")


def test_access_tokens_are_minted_only_with_a_session() -> None:
    callers = sorted(
        f"{module}:{function.lineno} {function.name}"
        for module, function in _functions()
        if "create_access_token" in _calls(function)
        and (module, function.name) != MINTER
    )
    assert not callers, (
        "Mint access tokens with sessions.issue_access_token_for_user (it sets "
        "sid from a persisted session), not create_access_token:\n" + "\n".join(callers)
    )


def test_the_minter_requires_a_session() -> None:
    present = {(module, function.name): function for module, function in _functions()}
    minter = present.get(MINTER)
    assert minter is not None, f"{MINTER} moved; update MINTER"
    args = {arg.arg: arg for arg in minter.args.kwonlyargs}
    defaults = dict(zip(minter.args.kwonlyargs, minter.args.kw_defaults, strict=True))
    session_arg = args.get("db_session")
    assert session_arg is not None, (
        "issue_access_token_for_user must take a required db_session"
    )
    assert defaults[session_arg] is None, (
        "issue_access_token_for_user must take a required db_session"
    )
