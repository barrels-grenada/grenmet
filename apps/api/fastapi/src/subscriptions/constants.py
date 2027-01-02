from dataclasses import dataclass

from src.email_colour import CLIENT_ACCENT, DEFAULT_ACCENT


@dataclass(frozen=True)
class MailingList:
    key: str
    name: str
    accent: str = CLIENT_ACCENT


# A product reuses this domain by adding its list here and its origin to
# SUBSCRIPTIONS_SITE_URLS.
MAILING_LISTS: dict[str, MailingList] = {
    "signal": MailingList(key="signal", name="Grenada Signal", accent=DEFAULT_ACCENT),
    "barrels": MailingList(
        key="barrels", name="Barrels Grenada", accent=DEFAULT_ACCENT
    ),
    # Fan-out target for published CAP alerts (src/cap/publish/email_channel.py).
    "gms-alerts": MailingList(key="gms-alerts", name="GMS weather alerts"),
    # Daily climate digest (src/worker/newsletter_digest.py, 07:30 Grenada time).
    "gms-newsletter": MailingList(key="gms-newsletter", name="GMS Weather Brief"),
}
# The notify-me list of each coming-soon Barrels app is added by src/app_waitlists
# (``list_hooks.add_mailing_lists``).

# Mailing list that receives published CAP alerts (email and web push).
CAP_ALERTS_LIST_KEY = "gms-alerts"

CONFIRM_PURPOSE = "subscription-confirm"
UNSUBSCRIBE_PURPOSE = "subscription-unsubscribe"
CONFIRMATION_TEMPLATE = "subscription-confirm"

# The daily digest (src/subscriptions/newsletter.py) and its list.
NEWSLETTER_LIST_KEY = "gms-newsletter"
NEWSLETTER_TEMPLATE = "newsletter"
#: ``newsletter:<day or test copy>:<subscription id>``, the key of each queued copy.
NEWSLETTER_KEY_PREFIX = "newsletter:"
# Feature flag (src/feature_flags): alert-first, shorter digests during hurricane season.
HURRICANE_MODE_FLAG = "newsletter-hurricane-mode"
# Preferences page of the newsletter's site, linked from every digest (ADR-0052).
NEWSLETTER_PREFERENCES_PATH = "/climate/newsletter/preferences"
# Staff permission for the test send (src/auth/permissions.py).
NEWSLETTER_TEST_PERMISSION = "newsletter.send_test"
# Admin console read of who signed up to each list (#2646, src/auth/permissions.py).
SUBSCRIPTIONS_READ_PERMISSION = "subscriptions.read"
