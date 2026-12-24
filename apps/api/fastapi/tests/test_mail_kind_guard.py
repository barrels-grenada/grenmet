"""Every place that sends or queues a mail names its kind (issue #3041).

Outside production a mail without a kind is held (``src/recipients.py``), also one that a
person waits for, such as a sign-in code. That is safe, but nobody would see why it never
came. So a call that forgets the kind fails here.

The other direction is worse: ``requested`` passes the list and can write to anybody. So
the places that may say it are listed. Add one only for a mail that its receiver asked
for, or cannot get in without, such as an invitation.
"""

import ast
from collections.abc import Iterator
from pathlib import Path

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
    "contact_forms/service.py": {"store_data_request"},
    "events/notifications.py": {"register"},
    "events/order_fulfilment.py": {"_queue_receipt"},
    "organisations/members.py": {"invite"},
    "subscriptions/service.py": {"subscribe"},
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
    "auth/app_service.py",
    "auth/breached_passwords.py",
    "auth/modern_service.py",
    "bookings/external_calendar.py",
    "cap/publish/dispatch.py",
    "cap/publish/email_channel.py",
    "cap/publish/last_known_good.py",
    "cap/publish/publishers.py",  # its webhooks ask the rule
    "cap/publish/push_channel.py",
    "cap/safe_fetch.py",
    "cap/service.py",
    "environmental/eonet_events.py",
    "environmental/nasa_power.py",
    "environmental/service.py",
    "environmental/swpc_space_weather.py",
    "environmental/usgs_quakes.py",
    "eregister/awc.py",
    "eregister/crosscheck.py",
    "eregister/network_seen.py",
    "eregister/wis2_replay.py",
    "flights/providers.py",
    "forecast_verification/open_meteo.py",
    "forecast_verification/service.py",
    "models_guidance/providers.py",
    "monitoring/uptime.py",
    "operational_metrics.py",
    "payments/providers/stripe.py",
    "payments/providers/wipay.py",
    "push/schemas.py",
    "subscriptions/newsletter.py",
    "turnstile.py",
    "webhooks_out/pinned_fetch.py",
}
WEB_LIBRARIES = {
    "aiohttp",
    "aiosmtplib",
    "http.client",
    "httpx",
    "requests",
    "telegram",
    "twilio",
    "urllib.request",
    "urllib3",
}


def _modules() -> Iterator[tuple[str, ast.Module]]:
    for path in sorted(SRC.rglob("*.py")):
        yield path.relative_to(SRC).as_posix(), ast.parse(path.read_text())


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


def asked_for(tree: ast.Module) -> set[str]:
    """Functions that name ``requested``, in a call or as the default of ``kind``, or
    that say who asked for a notice (``asked_for``)."""
    found: set[str] = set()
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
        if any(_says_requested(node) for node in [defaults.get("kind"), *kinds]) or any(
            keyword.arg == "asked_for" for keyword in keywords
        ):
            found.add(function.name)
    return found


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
    assert asked_for(tree) == {"welcome", "later", "ticket"}


def test_every_sending_place_names_its_kind() -> None:
    missing = {name: lines for name, tree in _modules() if (lines := unnamed(tree))}
    assert missing == {}, "Pass kind= (src/recipients.py): held without it on staging."


def test_only_listed_places_pass_the_test_list() -> None:
    found = {name: names for name, tree in _modules() if (names := asked_for(tree))}
    assert found == ASKED_FOR, "Did the receiver ask for this mail? See the file above."


def test_only_the_guarded_modules_reach_a_provider() -> None:
    found: dict[str, set[str]] = {}
    for name, tree in _modules():
        for node in ast.walk(tree):
            roots = (
                [alias.name for alias in node.names]
                if isinstance(node, ast.Import)
                else [node.module or ""]
                if isinstance(node, ast.ImportFrom)
                else []
            )
            used = {root.split(".")[0] for root in roots} & {
                "pywebpush",
                "resend",
                "smtplib",
            }
            if used:
                found.setdefault(name, set()).update(used)
    assert found == PROVIDERS


def test_a_new_module_that_calls_the_web_is_looked_at() -> None:
    found = set()
    for name, tree in _modules():
        for node in ast.walk(tree):
            names = (
                [alias.name for alias in node.names]
                if isinstance(node, ast.Import)
                else [f"{node.module}.{alias.name}" for alias in node.names]
                if isinstance(node, ast.ImportFrom)
                else []
            )
            if any(
                used == library or used.startswith(f"{library}.")
                for used in names
                for library in WEB_LIBRARIES
            ):
                found.add(name)
    assert found == ASKS_THE_RULE | WRITES_TO_NOBODY, (
        "Does it send to people or partners? Then ask recipients.held first. "
        "List it above either way."
    )
