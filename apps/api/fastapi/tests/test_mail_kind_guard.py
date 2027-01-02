"""Every place that sends or queues a mail names its kind (issue #3041).

Outside production a mail without a kind is held (``src/recipients.py``), also one that a
person waits for, such as a sign-in code. That is safe, but nobody would see why it never
came. So a call that forgets the kind fails here.

The other direction is worse: ``requested`` passes the list and can write to anybody. So
the places that may say it are listed. Add one only for a mail that its receiver asked
for, or cannot get in without, such as an invitation. An address from a form counts
only when it is proven, or when the mail itself proves it (a code, a link).

It reads the source, so it does not see a name that is put together while the program
runs (``getattr``, ``importlib``), nor what a listed library sends by itself, such as the
receipt of a payment provider.
"""

import ast
import functools
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

SRC = Path(__file__).parents[1] / "src"
# Each takes ``kind``. ``enqueue_email_once`` takes none: it only queues broadcasts.
SENDERS = {
    "enqueue_email",
    "queue_customer_email",
    "run_send",
    "send_email",
    "send_outbound_row",
}
ASKED_FOR = {
    "auth/account_security.py": {"new_recovery_codes"},
    "auth/app_service.py": {"_deliver_code_email", "_deliver_newsletter_email"},
    "auth/closed_accounts.py": {"_deliver"},
    "auth/closures.py": {"_mail"},
    "auth/devices.py": {"_deliver_alert"},
    "auth/email_change.py": {"notify_old_address"},
    "auth/modern_service.py": {"_deliver_setup_email", "email_confirm"},
    "auth/onboarding.py": {"confirm_activation"},
    "auth/passkeys/service.py": {
        "_apply_sign_count",
        "_disable",
        "registration_verify",
        "remove",
    },
    "auth/password_add.py": {"add_password"},
    "auth/personal_export.py": {"make_download"},
    "auth/routers/login.py": {"_deliver_reset_email"},
    "auth/service.py": {"delete_user", "set_password"},
    "auth/superuser_invitation.py": {"create_invitation"},
    "auth/totp_enrolment.py": {
        "_send_enrolment_code",
        "activate_totp_with_codes",
        "disable_totp",
    },
    "bookings/deposits.py": {"_confirm_accepted", "confirm_paid"},
    "bookings/email_code.py": {"request_code"},
    "bookings/public.py": {"_create_booking", "cancel_booking", "reschedule_booking"},
    "bookings/studio.py": {"_accept_for_payment", "confirm"},
    "contact_forms/router.py": {"send_my_data_request"},
    "events/notifications.py": {"register"},
    "events/order_fulfilment.py": {"_queue_receipt"},
    "organisations/join_requests.py": {"_say_no", "_say_yes"},
    "organisations/members.py": {"invite"},
    "subscriptions/service.py": {"subscribe"},
}
# These take the kind from what was stored or declared. Everywhere else it is a word that
# can be read at the call, or the function's own parameter, which its callers fill.
LOOKED_UP = {
    "notifications/dispatch.py": {"_deliver"},  # the event says who asked for it
    "notifications/outbox_handlers.py": {"deliver_email", "send_email"},  # stored
}
# Only these may talk to a provider, because only they ask ``recipients.held`` first.
PROVIDERS = {
    "email.py": {"resend", "smtplib"},
    "notifications/dispatch.py": {"resend"},  # the error classes
    "push/service.py": {"pywebpush"},
}
# A new sender can also be a plain web call (chat, SMS, a partner's address). So every
# module that imports a web library is listed. These write to people or partners and
# ask ``recipients.held``, here or in the one module that calls them.
ASKS_THE_RULE = {
    "cap/publish/wis2_channel.py",  # asked in storage/wis2box_incoming.py
    "content_distribution/meta_graph.py",  # asked in content_distribution/service.py
    "email.py",
    "push/service.py",
    "webhooks_out/delivery.py",
    "webhooks_out/pinned_post.py",  # asked by both callers
}
# These write to nobody: they read a source, check a proof or hand work to a service.
WRITES_TO_NOBODY = {
    "analytics/erasure.py",  # asks PostHog to delete a deleted account's record
    "auth/app_service.py",
    "auth/breached_passwords.py",
    "auth/modern_service.py",
    "aviationmet/report_lookup.py",
    "bookings/external_calendar.py",
    "cap/publish/dispatch.py",
    "cap/publish/email_channel.py",
    "cap/publish/last_known_good.py",
    "cap/publish/publishers.py",  # its webhooks ask the rule
    "cap/publish/push_channel.py",
    "cap/safe_fetch.py",
    "cap/service.py",
    "cap/validation.py",
    "environmental/eonet_events.py",
    "environmental/nasa_power.py",
    "environmental/service.py",
    "environmental/swpc_space_weather.py",
    "environmental/usgs_quakes.py",
    "eregister/awc.py",
    "eregister/crosscheck.py",
    "eregister/network_seen.py",
    "eregister/station_watch.py",
    "eregister/wis2_replay.py",
    "flights/providers.py",
    "forecast_verification/open_meteo.py",
    "forecast_verification/service.py",
    "models_guidance/providers.py",
    "monitoring/uptime.py",
    "operational_metrics.py",
    "payments/providers/stripe.py",
    "payments/providers/wipay.py",
    "payments/return_urls.py",
    "push/schemas.py",
    "storage/service.py",  # our own bucket; the one of wis2box asks the rule
    "subscriptions/newsletter.py",
    "turnstile.py",
    "webhooks_out/pinned_fetch.py",
    "webhooks_out/ssrf.py",
    "worker/main.py",
}
WEB_LIBRARIES = {
    "aiohttp",
    "aiosmtplib",
    "boto3",
    "ftplib",
    "http.client",
    "httpx",
    "requests",
    "socket",
    "subprocess",
    "telegram",
    "twilio",
    "urllib.request",
    "urllib3",
}
# How many calls in each module can write to the outside, also through a web client that
# another module made. One more has to be looked at: does it ask the rule, or reach
# nobody? A route such as ``@router.post`` is not a call to the outside.
WRITING = {
    "patch",
    "post",
    "post_pinned",
    "put",
    "put_object",
    "request",
    "send",
    "send_message",
    "SMTP",
    "SMTP_SSL",
    "webpush",
}
WRITES = {
    "analytics/erasure.py": 1,  # the deletion request to PostHog
    "auth/modern_service.py": 1,  # Google checks a sign-in
    "bookings/email_code.py": 2,  # our own store of codes
    "cap/publish/publishers.py": 1,
    "cap/publish/push_channel.py": 1,
    "content_distribution/meta_graph.py": 5,
    "email.py": 7,
    "events/router.py": 1,  # a message that stays in the events app
    "flights/providers.py": 1,  # our own sign-in at the source
    "hr/leave/ledger.py": 2,  # an entry in the leave ledger
    "hr/leave/service.py": 1,  # the same
    "hr/workflow/finalize.py": 1,  # the same
    "main.py": 1,  # the API's own answer
    "payments/providers/stripe.py": 2,
    "payments/providers/wipay.py": 1,
    "push/service.py": 2,
    "storage/service.py": 1,
    "storage/wis2box_incoming.py": 1,  # its settings ask (``Wis2boxIncomingConfig.sink``)
    "turnstile.py": 1,
    "webhooks_out/delivery.py": 3,
    "webhooks_out/pinned_post.py": 1,
}
# Our own helpers that send without asking the rule, and each place that names one. All
# of these places ask first, or belong to a function that does.
UNASKED = {
    "GraphClient",
    "_call_meta",
    "_deliver_to_hook",
    "_post_to_a_reachable_address",
    "_publish_live",
    "_resend_send",
    "_send_blocking",
    "post_pinned",
    "publish_facebook",
    "publish_instagram",
    "s3_sink",
}
NAMES_A_HELPER = {
    "cap/publish/publishers.py": [
        "_deliver_to_hook",
        "_post_to_a_reachable_address",
        "post_pinned",
    ],
    "content_distribution/meta_graph.py": ["GraphClient"] * 3,  # its own parameters
    "content_distribution/service.py": [
        "GraphClient",
        "GraphClient",
        "_call_meta",
        "_publish_live",
        "publish_facebook",
        "publish_instagram",
    ],
    "email.py": ["_resend_send"] * 2,
    "push/service.py": ["_send_blocking"],
    "storage/wis2box_incoming.py": ["s3_sink"],
    "webhooks_out/delivery.py": ["post_pinned"],
}
# These use one without asking, and may: the first only reads whether a picture is ready,
# and the settings of the second ask.
NEEDS_NO_QUESTION = {"_wait_until_ready", "default_sink"}
# Every other package that ``src`` imports. None of them writes to people from here. A new
# one fails until somebody has looked: can it send a mail, a text message or a post?
OTHER_LIBRARIES = {
    "PIL",
    "alembic",
    "anthropic",
    "anyio",
    "arq",
    "astral",
    "asyncpg",
    "bcrypt",
    "botocore",
    "cdsapi",
    "copernicusmarine",
    "cryptography",
    "defusedxml",
    "ecmwf",
    "fastapi",
    "gms_ingest",
    "jinja2",
    "jwt",
    "limits",
    "lxml",
    "markupsafe",
    "numpy",
    "pandas",
    "py_vapid",
    "pydantic",
    "pydantic_core",
    "pydantic_settings",
    "pyotp",
    "redis",
    "saxonche",
    "scalar_fastapi",
    "sentry_sdk",
    "shapely",
    "signxml",
    "slowapi",
    "sqlalchemy",
    "starlette",
    "stripe",
    "weasyprint",
    "webauthn",
    "xarray",
    "xmlschema",
}


@functools.cache
def _sources() -> dict[str, ast.Module]:
    return {
        path.relative_to(SRC).as_posix(): ast.parse(path.read_text())
        for path in sorted(SRC.rglob("*.py"))
    }


def _modules() -> Iterator[tuple[str, ast.Module]]:
    yield from _sources().items()


def _imports(tree: ast.Module) -> set[str]:
    """Every name that a module imports, with the package in front."""
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and not node.level:
            names.update(f"{node.module}.{alias.name}" for alias in node.names)
    return names


def _uses(tree: ast.Module, libraries: set[str]) -> set[str]:
    return {
        library
        for library in libraries
        for name in _imports(tree)
        if name == library or name.startswith(f"{library}.")
    }


def _name(call: ast.Call) -> str:
    func = call.func
    return func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")


def unnamed(tree: ast.Module) -> list[int]:
    """Lines of the calls to a sender that do not pass ``kind``."""
    return [
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and _name(node) in SENDERS
        and not any(keyword.arg == "kind" for keyword in node.keywords)
    ]


def _says_requested(node: ast.AST | None) -> bool:
    return node is not None and any(
        isinstance(part, ast.Constant) and part.value == "requested"
        for part in ast.walk(node)
    )


def asked_for(tree: ast.Module) -> list[str]:
    """Functions that name ``requested``, in a call or as the default of ``kind``, or
    that say who asked for a notice (``asked_for``). A function stands here once for each
    time, so a second mail in a listed place is seen too."""
    found: list[str] = []
    for function in ast.walk(tree):
        if not isinstance(function, ast.FunctionDef | ast.AsyncFunctionDef):
            continue
        arguments = function.args
        defaults = dict(
            zip(
                [argument.arg for argument in arguments.kwonlyargs],
                arguments.kw_defaults,
                strict=True,
            )
        )
        keywords = [
            keyword
            for node in ast.walk(function)
            if isinstance(node, ast.Call)
            for keyword in node.keywords
        ]
        kinds = [keyword.value for keyword in keywords if keyword.arg == "kind"]
        times = sum(_says_requested(node) for node in [defaults.get("kind"), *kinds])
        times += sum(keyword.arg == "asked_for" for keyword in keywords)
        found += [function.name] * times
    return sorted(found)


def _takes_a_kind(function: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    return any(
        argument.arg == "kind" and "EmailKind" in ast.unparse(argument.annotation)
        for argument in [*function.args.args, *function.args.kwonlyargs]
        if argument.annotation is not None
    )


def unclear(tree: ast.Module, takers: set[str]) -> set[str]:
    """Functions that hand on a ``kind`` which cannot be read there: neither a word, nor a
    choice between words, nor their own parameter."""

    def clear(node: ast.AST, own: bool) -> bool:
        if isinstance(node, ast.IfExp):
            return clear(node.body, own) and clear(node.orelse, own)
        return isinstance(node, ast.Constant) or (
            own and isinstance(node, ast.Name) and node.id == "kind"
        )

    return {
        function.name
        for function in ast.walk(tree)
        if isinstance(function, ast.FunctionDef | ast.AsyncFunctionDef)
        for call in ast.walk(function)
        if isinstance(call, ast.Call) and _name(call) in takers
        for keyword in call.keywords
        if keyword.arg == "kind" and not clear(keyword.value, _takes_a_kind(function))
    }


def writes(tree: ast.Module) -> int:
    routes = {
        id(decorator)
        for node in ast.walk(tree)
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
        for decorator in node.decorator_list
    }
    return sum(
        isinstance(node, ast.Call) and _name(node) in WRITING and id(node) not in routes
        for node in ast.walk(tree)
    )


def names_a_helper(tree: ast.AST) -> list[str]:
    """Each use of one of our own helpers that send without asking: a call, an import, or
    the function handed on to somebody else."""
    found: list[str] = []
    for node in ast.walk(tree):
        match node:
            case ast.Attribute(attr=name) | ast.Name(id=name) | ast.alias(name=name):
                found += [name] if name in UNASKED else []
    return sorted(found)


def uses_one_unasked(tree: ast.Module) -> set[str]:
    """Functions that use such a helper and do not ask the rule themselves."""
    return {
        function.name
        for function in ast.walk(tree)
        if isinstance(function, ast.FunctionDef | ast.AsyncFunctionDef)
        and names_a_helper(function)
        and not any(
            isinstance(node, ast.Call) and ast.unparse(node.func) == "recipients.held"
            for node in ast.walk(function)
        )
    }


def test_the_guard_sees_a_call_without_a_kind() -> None:
    source = """
async def welcome(session):
    enqueue_email(session, to_email=a)
    await run_send(send_email, kind="requested", email_to=a)
    service.enqueue_email(session, **values)
def later(*, kind="requested"): ...
def staff(): EventDef(key="a")
def ticket(): EventDef(key="b", asked_for=own)
"""
    tree = ast.parse(source)
    assert unnamed(tree) == [3, 5]
    assert asked_for(tree) == ["later", "ticket", "welcome"]


def test_the_guard_sees_a_second_mail_in_a_listed_place() -> None:
    source = """
def delete_user(session):
    enqueue_email(session, to_email=a, kind="requested")
    enqueue_email(session, to_email=b, kind="requested")
"""
    assert asked_for(ast.parse(source)) == ["delete_user", "delete_user"]


def test_the_guard_sees_a_kind_that_cannot_be_read() -> None:
    source = """
def word(): enqueue_email(kind="broadcast")
def choice(actor): enqueue_email(kind="requested" if actor is None else "broadcast")
def handed_on(*, kind: EmailKind): enqueue_email(kind=kind)
def variable():
    kind = "requested"
    enqueue_email(kind=kind)
def another_kind(*, kind: str): enqueue_email(kind=kind)
def half(actor): enqueue_email(kind=actor.kind if actor else "broadcast")
"""
    assert unclear(ast.parse(source), {"enqueue_email"}) == {
        "another_kind",
        "half",
        "variable",
    }


@pytest.mark.parametrize(
    "source",
    [
        "from src.content_distribution.meta_graph import publish_facebook as post",
        "meta_graph.GraphClient(access_token=a, api_version=b).post('me/feed', data=c)",
        "meta_graph.publish_instagram(client, account_id=a, image_url=b)",
        "pinned_post.post_pinned(client, url=a, address=b, body=c, headers=d)",
        "later(pinned_post.post_pinned, client)",
        "email._resend_send(params, None)",
        "service._call_meta(client, row, account, None)",
        "publishers._deliver_to_hook(url=a, secret_ref=None, body=b, event_id=c)",
        "from src.push.service import _send_blocking as quick",
        "run_in_threadpool(push_service._send_blocking, subscription, payload)",
        "wis2box_incoming.s3_sink(config)('incoming/a.csv', b'', 'text/csv')",
    ],
)
def test_the_guard_sees_a_new_use_of_a_helper_that_does_not_ask(source: str) -> None:
    assert len(names_a_helper(ast.parse(source))) == 1


def test_every_use_of_a_helper_that_does_not_ask_is_looked_at() -> None:
    found = {name: uses for name, tree in _modules() if (uses := names_a_helper(tree))}
    assert found == NAMES_A_HELPER, "Ask recipients.held before it, then list it above."


def test_the_guard_sees_a_helper_around_a_helper() -> None:
    source = """
async def quick(row):
    return await _call_meta(client, row, account, None)
async def asks(row):
    if recipients.held("social"):
        return None
    return await _call_meta(client, row, account, None)
"""
    assert uses_one_unasked(ast.parse(source)) == {"quick"}


def test_a_helper_around_a_helper_is_listed_too() -> None:
    found = {name for _, tree in _modules() for name in uses_one_unasked(tree)}
    assert found - UNASKED == NEEDS_NO_QUESTION, (
        "Ask recipients.held in it, or list it in UNASKED, so that its uses are seen."
    )


def test_every_sending_place_names_its_kind() -> None:
    missing = {name: lines for name, tree in _modules() if (lines := unnamed(tree))}
    assert missing == {}, "Pass kind= (src/recipients.py): held without it on staging."


def test_only_listed_places_pass_the_test_list() -> None:
    found = {name: names for name, tree in _modules() if (names := asked_for(tree))}
    assert found == {name: sorted(places) for name, places in ASKED_FOR.items()}, (
        "Did the receiver ask for this mail? See the file above."
    )


def test_every_kind_can_be_read_where_it_is_given() -> None:
    takers = {"run_send"} | {
        function.name
        for _, tree in _modules()
        for function in ast.walk(tree)
        if isinstance(function, ast.FunctionDef | ast.AsyncFunctionDef)
        and _takes_a_kind(function)
    }
    assert takers >= SENDERS
    found = {
        name: names for name, tree in _modules() if (names := unclear(tree, takers))
    }
    assert found == LOOKED_UP, "Write the kind as a word, so a reader can see it."


def test_only_the_guarded_modules_reach_a_provider() -> None:
    mail = {library for used in PROVIDERS.values() for library in used}
    found = {name: used for name, tree in _modules() if (used := _uses(tree, mail))}
    assert found == PROVIDERS


def test_a_new_module_that_calls_the_web_is_looked_at() -> None:
    found = {name for name, tree in _modules() if _uses(tree, WEB_LIBRARIES)}
    assert found == ASKS_THE_RULE | WRITES_TO_NOBODY, (
        "Does it send to people or partners? Then ask recipients.held first. "
        "List it above either way."
    )


def test_the_guard_sees_a_web_client_of_another_module() -> None:
    source = """
@router.post("/orders")
async def tell_partner():
    async with delivery._client() as client:
        await client.post(url, content=body)
"""
    assert writes(ast.parse(source)) == 1


def test_a_new_call_that_writes_to_the_outside_is_looked_at() -> None:
    found = {name: calls for name, tree in _modules() if (calls := writes(tree))}
    assert found == WRITES, (
        "Does the new call ask recipients.held, or reach nobody? "
        "List it above either way."
    )


def test_a_new_library_is_looked_at() -> None:
    found = {name.split(".")[0] for _, tree in _modules() for name in _imports(tree)}
    listed = WEB_LIBRARIES | {used for names in PROVIDERS.values() for used in names}
    new = found - {"src"} - sys.stdlib_module_names - listed
    assert new == OTHER_LIBRARIES, "Can it send to people? List it above either way."
