#!/usr/bin/env python3
"""Create a private runner-only .env.local. Never executes dotenv content."""
import base64
import binascii
import importlib.util
import ipaddress
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import quote, urlparse


def _sibling(name):
    """Load scripts/production/<name>.py, wherever this script is run or loaded from."""
    spec = importlib.util.spec_from_file_location(name, Path(__file__).resolve().with_name(f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


load_cloudflare_ranges = _sibling("cloudflare_ranges").load


def read_config(path):
    result = {}
    for line in Path(path).read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator or not re.fullmatch(r"[A-Z][A-Z0-9_]*", key):
            raise ValueError("Invalid non-secret configuration entry")
        result[key] = value
    return result


# Secrets the deployment cannot start without; the CI preflight reads this list.
REQUIRED_SECRETS = ["POSTGRES_USER", "POSTGRES_PASSWORD", "FASTAPI_DB_PASSWORD", "SECRET_KEY", "FIRST_SUPERUSER", "FIRST_SUPERUSER_PASSWORD", "RESEND_API_KEY", "EMAIL", "USERNAME", "HASHED_PASSWORD", "PAYLOAD_SECRET", "GAA_ADMIN_SSO_CLIENT_SECRET", "CMS_SSO_CLIENT_SECRET", "TRUSTED_WEB_SECRET", "EMAIL_HASH_PEPPER"]
REQUIRED_SECRETS += [f"{domain}_DB_PASSWORD" for domain in ["WXWATCH", "WXPRODUCTS", "EREGISTER", "TRANSPORT", "JANITORIAL", "CMS"]]
# Traefik basic-auth user list (htpasswd bcrypt lines, comma-separated) that only
# staging uses: Adminer's own gate. Staging web access is a Cloudflare Access gate,
# not a password. Production never receives it, so a staging credential cannot
# open anything there.
STAGING_ONLY_SECRETS = ["ADMINER_BASIC_AUTH_USERS"]
HTPASSWD_BCRYPT = re.compile(r"[^\s:,$]+:\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}")
# As src/recipients.py reads them: a whole address, or a domain that stands for every mailbox on it.
TEST_RECIPIENT = re.compile(r"([A-Za-z0-9._%+-]+@)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
# As a domain, one of these would let a test environment write to the public.
PUBLIC_MAIL = {
    "aol.com", "gmail.com", "gmx.com", "googlemail.com", "hotmail.com", "icloud.com", "live.com",
    "mail.com", "me.com", "msn.com", "outlook.com", "proton.me", "protonmail.com", "spiceisle.com",
    "yahoo.com", "ymail.com",
}


def fernet_keys(environment, name):
    """A JSON array of Fernet keys (current key first). The error never echoes values."""
    try:
        keys = json.loads(environment.get(name, "") or "[]")
        if not isinstance(keys, list) or any(not isinstance(key, str) for key in keys):
            raise ValueError
        if any(len(base64.b64decode(key.encode("ascii"), altchars=b"-_", validate=True)) != 32 for key in keys):
            raise ValueError
    except (ValueError, UnicodeError, binascii.Error):
        raise ValueError(f"{name} must be a JSON array of Fernet keys") from None
    return keys


PAYSLIP_KEY_ID = re.compile(r"[A-Za-z0-9_-]{1,32}")
# A deploy-safe subset: the value is written into a quoted env file and passed
# through compose interpolation, so no quotes, "$", backslashes or spaces.
PAYSLIP_KEY_SECRET = re.compile(r"[A-Za-z0-9._~+/=-]{32,}")


def payslip_hmac_keys(environment):
    """Optional keyid:secret pairs, comma separated, current key first.

    Unset is allowed (the API then refuses to issue payslips). The error names
    the entry position only and never echoes a key id or secret.
    """
    raw = (environment.get("PAYSLIP_HMAC_KEYS", "") or "").strip()
    if not raw:
        return ""
    seen = set()
    for position, item in enumerate(raw.split(","), start=1):
        key_id, separator, secret = item.strip().partition(":")
        if not separator or not PAYSLIP_KEY_ID.fullmatch(key_id):
            raise ValueError(f"PAYSLIP_HMAC_KEYS entry {position} must look like keyid:secret") from None
        if not PAYSLIP_KEY_SECRET.fullmatch(secret):
            raise ValueError(
                f"PAYSLIP_HMAC_KEYS entry {position} needs a secret of at least 32 "
                "letters, digits or . _ ~ + / = -"
            ) from None
        if key_id in seen:
            raise ValueError(f"PAYSLIP_HMAC_KEYS entry {position} repeats a key id") from None
        seen.add(key_id)
    return ",".join(item.strip() for item in raw.split(","))


# Edge settings for CLOUDFLARE_PROXY_ENABLED (docs/operations/cloudflare-proxy.md).
# Off is Traefik's own default (forwarded headers trusted from nobody) and the
# existing TLS challenge, so an unset switch changes nothing. On, all four move
# together: Traefik trusts forwarded headers only from Cloudflare's ranges, the
# per-client cap and the visitor address skip Cloudflare's hop (2 = Cloudflare
# then Traefik), and certificates renew over HTTP because Cloudflare terminates
# TLS in front of the origin.
#
# On also turns on the origin gate: a connection from a Cloudflare address
# without the zone's secret header (CLOUDFLARE_ORIGIN_SECRET, set on every
# request by a Cloudflare Transform Rule, scripts/production/cloudflare-origin-header.py)
# is refused with 403 before any router sees it. Cloudflare's addresses are
# shared by every Cloudflare customer, so without this anyone's Worker could
# connect to the droplet and choose its own X-Forwarded-For. Direct connections
# from elsewhere are not matched: Traefik never trusts their forwarded headers.
# CLOUDFLARE_ORIGIN_SECRET_PREVIOUS is also accepted while a rotation is applied.
ORIGIN_HEADER = "X-Barrels-Origin"
# Off: a rule no request can match (no TCP client has the broadcast address).
ORIGIN_GATE_OFF = "ClientIP(`255.255.255.255/32`)"
ORIGIN_SECRET = re.compile(r"[A-Za-z0-9_-]{32,128}")
EDGE_OFF = {
    "VISITOR_IP_PROXY_HOPS": "1",
    "TRAEFIK_FORWARDED_HEADERS": "insecure=false",
    "TRAEFIK_CLIENT_IP_DEPTH": "0",
    "TRAEFIK_ACME_CHALLENGE": "tlschallenge=true",
    "TRAEFIK_ORIGIN_GATE_RULE": ORIGIN_GATE_OFF,
}


def origin_gate_rule(ranges, secrets):
    sources = " || ".join(f"ClientIP(`{network}`)" for network in ranges)
    accepted = " && ".join(f"!Header(`{ORIGIN_HEADER}`, `{secret}`)" for secret in secrets)
    return f"({sources}) && {accepted}"


def origin_secrets(environment, values):
    """The accepted origin secrets (current first). Errors never echo values."""
    current = environment.get("CLOUDFLARE_ORIGIN_SECRET", "")
    previous = environment.get("CLOUDFLARE_ORIGIN_SECRET_PREVIOUS", "")
    if not current:
        raise ValueError("CLOUDFLARE_ORIGIN_SECRET is required when CLOUDFLARE_PROXY_ENABLED is true")
    for name, value in (("CLOUDFLARE_ORIGIN_SECRET", current), ("CLOUDFLARE_ORIGIN_SECRET_PREVIOUS", previous)):
        if value and not ORIGIN_SECRET.fullmatch(value):
            raise ValueError(f"{name} must be 32 to 128 letters, digits, '-' or '_' (openssl rand -hex 32)")
    if previous == current:
        previous = ""
    others = {
        value
        for key, value in values.items()
        if value and (key.endswith(("_SECRET", "_PASSWORD", "_KEY", "_TOKEN")) or key == "EMAIL_HASH_PEPPER")
    }
    if current in others or previous in others:
        raise ValueError("CLOUDFLARE_ORIGIN_SECRET must differ from every other deployment secret")
    return [current, previous] if previous else [current]


# WiPay (#1671 item 7): plain settings, each with the app's own default (src/payments/config.py).
# A blank or unset variable takes the default; any other value must be one the app accepts,
# so a bad variable stops the deploy here, not at the API's start-up. The error names the
# variable only, never the value. The countries are the platforms the WiPay adapter serves
# (src/payments/providers/wipay.py).
WIPAY_SETTINGS = {
    "PAYMENTS_WIPAY_FEE_STRUCTURE": ("merchant_absorb", {"customer_pay", "merchant_absorb", "split"}),
    "PAYMENTS_WIPAY_METHOD": ("credit_card_co", {"credit_card_co", "3co_simple"}),
    "PAYMENTS_WIPAY_COUNTRY_CODE": ("GD", {"BB", "GD", "GY", "JM", "TT"}),
    "PAYMENTS_WIPAY_ORIGIN": ("BarrelsBookings", re.compile(r"[A-Za-z0-9_-]{1,64}")),
}


def wipay_settings(environment):
    values = {}
    for name, (default, allowed) in WIPAY_SETTINGS.items():
        value = environment.get(name, "") or default
        if isinstance(allowed, set):
            if value not in allowed:
                raise ValueError(f"{name} must be one of: {', '.join(sorted(allowed))}")
        elif not allowed.fullmatch(value):
            raise ValueError(f"{name} must be 1 to 64 letters, digits, '-' or '_'")
        values[name] = value
    return values


def cloudflare_edge(environment, values):
    switch = environment.get("CLOUDFLARE_PROXY_ENABLED", "")
    if switch not in {"", "true", "false"}:
        raise ValueError("CLOUDFLARE_PROXY_ENABLED must be true or false")
    if switch != "true":
        return {"CLOUDFLARE_PROXY_ENABLED": "false", **EDGE_OFF}
    ranges = load_cloudflare_ranges()
    return {
        "CLOUDFLARE_PROXY_ENABLED": "true",
        "VISITOR_IP_PROXY_HOPS": "2",
        "TRAEFIK_FORWARDED_HEADERS": "trustedIPs=" + ",".join(ranges),
        "TRAEFIK_CLIENT_IP_DEPTH": "1",
        "TRAEFIK_ACME_CHALLENGE": "httpchallenge.entrypoint=web",
        "TRAEFIK_ORIGIN_GATE_RULE": origin_gate_rule(ranges, origin_secrets(environment, values)),
    }


# The core database image, its data mount and its volume move together
# (docs/operations/postgres-18-upgrade.md). PostgreSQL 17 images keep their data at
# /var/lib/postgresql/data. 18 keeps it in /var/lib/postgresql/18/docker and refuses to
# start with anything mounted at .../data, so the mount follows the image's major.
# Mounting a 17 volume at the 18 path would make a 17 image start an empty database
# inside it, which is why the mount is never set by hand.
POSTGRES_IMAGE = re.compile(
    r"(?:postgres:(?P<plain>17|18)|postgis/postgis:(?P<postgis>17-3\.5|18-3\.7))@sha256:[0-9a-f]{64}"
)
POSTGRES_DATA_MOUNT = {17: "/var/lib/postgresql/data", 18: "/var/lib/postgresql"}
# A volume created for a newer major carries it in its name (grenmet_pgdata18); the
# volumes that predate the upgrade hold 17 and keep their names. So an image cannot be
# paired with a volume of another major, which would stop the database at start-up.
VOLUME_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")
VOLUME_MAJOR = re.compile(r"pgdata(1[0-9])$")


# Point-in-time recovery (#2195, docs/operations/pitr.md), off unless PITR_ENABLED is
# "true". On, all six are required, and a refusal names the setting, never its value.
RECOVERY_IMAGE = re.compile(r"ghcr\.io/barrels-grenada/postgres-walg@sha256:[0-9a-f]{64}")
PITR_FORMATS = {
    "PITR_WALG_GENERATION": (r"g[1-9][0-9]*", "must be g and a number from 1 (g1, g2, ...)"),
    "PITR_R2_ENDPOINT": (
        r"https://[0-9a-f]{32}(?:\.eu)?\.r2\.cloudflarestorage\.com",
        "must be https://<account id>.r2.cloudflarestorage.com",
    ),
    "PITR_R2_ACCESS_KEY_ID": (r"\S{16,}", "must be the key id of the host token, without spaces"),
    "PITR_R2_SECRET_ACCESS_KEY": (r"\S{16,}", "must be the secret of the host token, without spaces"),
}
# One armored block on one line, each line break written as the two characters \n.
PITR_PUBLIC_KEY = re.compile(
    r"-----BEGIN PGP PUBLIC KEY BLOCK-----(?:\\n[^\\]*)+\\n-----END PGP PUBLIC KEY BLOCK-----\\n"
)


def approved_recovery_image():
    """The one image recovery may run: from the reviewed file, never from a setting."""
    # One character per byte: plain text only, so that every reader sees the same lines.
    text = Path(__file__).resolve().with_name("recovery-image.txt").read_bytes().decode("latin-1")
    images = [line for line in text.split("\n") if line and not line.startswith("#")]
    plain = not re.search(r"[^\n -~]", text)
    if not plain or len(images) != 1 or not RECOVERY_IMAGE.fullmatch(images[0]):
        raise ValueError(
            "PITR_ENABLED needs one approved image in scripts/production/recovery-image.txt, "
            "as ghcr.io/barrels-grenada/postgres-walg@sha256:<digest>"
        )
    return images[0]


def point_in_time_recovery(environment, deployment_environment):
    """The overlay's settings, or nothing at all while recovery is off."""
    switch = environment.get("PITR_ENABLED", "")
    if switch not in {"", "true", "false"}:
        raise ValueError("PITR_ENABLED must be true or false")
    if switch != "true":
        return {}
    values = {"PITR_ENABLED": "true", "PITR_POSTGRES_IMAGE": approved_recovery_image()}
    for key, (pattern, rule) in PITR_FORMATS.items():
        value = environment.get(key, "")
        if not re.fullmatch(pattern, value):
            raise ValueError(f"{key} {rule}")
        values[key] = value
    # The environment is part of the path, so staging can never write to production's archive.
    prefix = environment.get("PITR_WALG_S3_PREFIX", "")
    if not re.fullmatch(rf"s3://[a-z0-9][a-z0-9-]{{1,61}}[a-z0-9]/{deployment_environment}/pitr", prefix):
        raise ValueError(f"PITR_WALG_S3_PREFIX must be s3://<bucket>/{deployment_environment}/pitr")
    values["PITR_WALG_S3_PREFIX"] = prefix
    key = environment.get("PITR_WALG_PGP_PUBLIC_KEY", "").replace("\r", "").strip().replace("\n", "\\n")
    if key and not key.endswith("\\n"):
        key += "\\n"
    # The private key must never reach this host: it could read every backup.
    if "PRIVATE" in key or key.count("BEGIN PGP") != 1 or not PITR_PUBLIC_KEY.fullmatch(key):
        raise ValueError("PITR_WALG_PGP_PUBLIC_KEY must be one armored PGP public key and no private key")
    values["PITR_WALG_PGP_PUBLIC_KEY"] = key
    return values


def core_postgres(config, environment):
    """Image, data mount and volume of the core database, checked as one set."""
    image = environment.get("CORE_POSTGRES_IMAGE", "")
    match = POSTGRES_IMAGE.fullmatch(image)
    if not match:
        raise ValueError("CORE_POSTGRES_IMAGE must pin an approved PostgreSQL 17 or 18 image digest")
    if image.startswith("postgis/") and environment.get("POSTGIS_RESTORE_VERIFIED") != "true":
        raise ValueError("PostGIS rollout requires an operator-recorded isolated restore verification")
    major = int((match.group("plain") or match.group("postgis")).split("-")[0])
    # CORE_PGDATA_VOLUME (a GitHub environment variable) switches the volume during the
    # upgrade; unset keeps the committed PGDATA_VOLUME of the environment file.
    volume = environment.get("CORE_PGDATA_VOLUME", "") or config.get("PGDATA_VOLUME", "")
    if not VOLUME_NAME.fullmatch(volume):
        raise ValueError("PGDATA_VOLUME (or CORE_PGDATA_VOLUME) must be a Docker volume name")
    tagged = VOLUME_MAJOR.search(volume)
    volume_major = int(tagged.group(1)) if tagged else 17
    if volume_major != major:
        raise ValueError(
            f"CORE_POSTGRES_IMAGE is PostgreSQL {major} but the data volume holds PostgreSQL "
            f"{volume_major}: change CORE_POSTGRES_IMAGE and CORE_PGDATA_VOLUME together"
        )
    return {
        "CORE_POSTGRES_IMAGE": image,
        "CORE_POSTGRES_DATA_MOUNT": POSTGRES_DATA_MOUNT[major],
        "PGDATA_VOLUME": volume,
    }


# Application object storage (issue #1146): every environment reads STORAGE_*.
# Staging first stored the same bucket as DO_SPACES_*, which deploy.yml passes as
# LEGACY_DO_SPACES_* on staging only. Until the owner adds STORAGE_* there, each unset
# STORAGE_* name falls back to its old name, with a deprecation notice. Production
# never falls back: its DO_SPACES_* name the backup store, not the application's.
STORAGE_FALLBACK = {
    "STORAGE_ENDPOINT_URL": "DO_SPACES_ENDPOINT",
    "STORAGE_REGION": "DO_SPACES_REGION",
    "STORAGE_BUCKET": "DO_SPACES_BUCKET",
    "STORAGE_ACCESS_KEY_ID": "DO_SPACES_ACCESS_KEY_ID",
    "STORAGE_SECRET_ACCESS_KEY": "DO_SPACES_SECRET_ACCESS_KEY",
}


def app_storage(environment, deployment_environment):
    """The STORAGE_* values and the old names used in their place (names only)."""
    values = {key: environment.get(key, "") for key in STORAGE_FALLBACK}
    used = []
    if deployment_environment != "staging":
        return values, used
    for key, old in STORAGE_FALLBACK.items():
        legacy = environment.get(f"LEGACY_{old}", "")
        if not values[key] and legacy:
            values[key] = legacy
            used.append(old)
    return values, used


def allowed_test_recipients(environment, deployment_environment, notices):
    """The people whom staging may write to unasked (docs/env.md, "Test recipients").

    Production writes to everybody and never gets the list. An error names no entry: the
    log of a deploy is public. Without a list the deploy goes on and says so: staging then
    writes to nobody unasked."""
    if deployment_environment != "staging":
        return ""
    entries = [entry.strip() for entry in environment.get("NON_PRODUCTION_RECIPIENTS", "").split(",")]
    entries = [entry for entry in entries if entry]
    if not all(TEST_RECIPIENT.fullmatch(entry) for entry in entries):
        raise ValueError("NON_PRODUCTION_RECIPIENTS must be comma-separated email addresses or domain names")
    if any(entry.lower() in PUBLIC_MAIL for entry in entries):
        raise ValueError("NON_PRODUCTION_RECIPIENTS names a public mail provider as a domain: list the addresses instead")
    if not entries and notices is not None:
        notices.append((
            "No test recipients",
            "NON_PRODUCTION_RECIPIENTS is not set: staging sends the mail that people ask for and holds all the"
            " rest (docs/env.md, Test recipients).",
        ))
    return ",".join(entries)


def storage_notice(used):
    return (
        "Deprecated: staging application storage read " + ", ".join(used)
        + " because the matching STORAGE_* secrets are not set. Add STORAGE_ENDPOINT_URL,"
        " STORAGE_REGION, STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID and STORAGE_SECRET_ACCESS_KEY"
        " to the staging environment (docs/env.md); keep DO_SPACES_* for the backup workflows."
    )


# Independent signing, encryption and shared-header secrets. Each guards a
# different trust boundary, so one leaked value must never unlock another.
# Database passwords are left out: they are per-role credentials, not keys.
DISTINCT_SECRETS = (
    "SECRET_KEY",
    "PAYLOAD_SECRET",
    "TRUSTED_WEB_SECRET",
    "EMAIL_HASH_PEPPER",
    "CMS_DISTRIBUTION_SECRET",
    "EVENTS_SCAN_SIGNING_KEY",
    "EMAIL_RENDER_SECRET",
    "RESEND_WEBHOOK_SECRET",
    "WXWATCH_INGEST_TOKEN",
    "WXWATCH_RECEIVER_TOKEN",
    "MONITORING_PROBE_TOKEN",
)
DISTINCT_KEY_LISTS = ("AUTH_TOTP_ENCRYPTION_KEYS", "ORG_SECRET_ENCRYPTION_KEYS")


def require_distinct_secrets(values, environment):
    """Refuse a value reused across independent secrets.

    Values are compared in memory only; the error names the two settings and
    never echoes a value.
    """
    owners = {}

    def claim(name, value):
        if not value:
            return
        other = owners.get(value)
        if other is not None and other != name:
            raise ValueError(f"{name} must differ from {other} (independent secrets must not share a value)")
        owners.setdefault(value, name)

    for name in DISTINCT_SECRETS:
        claim(name, values.get(name, ""))
    for name in values:
        if name.endswith("_SSO_CLIENT_SECRET"):
            claim(name, values[name])
    for name in DISTINCT_KEY_LISTS:
        for key in json.loads(values.get(name) or "[]"):
            claim(name, key)
    for item in (values.get("PAYSLIP_HMAC_KEYS") or "").split(","):
        claim("PAYSLIP_HMAC_KEYS", item.partition(":")[2])


def bot_check(environment, values, deployment_environment):
    """Production must deploy with the Turnstile bot check fully configured (#2665).

    The first of two layers: this render runs before any container is replaced, so
    a refusal leaves the running release untouched. The API's readiness probe is
    the second layer. TURNSTILE_EMERGENCY_OFF=true is the only way past it, for an
    emergency such as a Cloudflare widget fault; it does not switch any form's
    check off. Every production render is held to it: a deploy, a rollback deploy
    and the database upgrade workflow. Staging has no requirement. Messages name
    settings, never values.
    """
    emergency_off = environment.get("TURNSTILE_EMERGENCY_OFF", "")
    if emergency_off not in {"", "true", "false"}:
        raise ValueError("TURNSTILE_EMERGENCY_OFF must be true or false")
    emergency_off = "true" if emergency_off == "true" else "false"
    # The API reads TURNSTILE_ENABLED as a boolean. As with BILLING_STRIPE_LIVE_ENABLED,
    # true/false in any case (and with stray spaces) is accepted and written back in
    # lowercase, so "True" or a trailing space never refuses a routine deploy.
    enabled = values.get("TURNSTILE_ENABLED", "")
    word = enabled.strip().lower()
    if word in {"", "true", "false"}:
        enabled = word
    elif deployment_environment == "production":
        # Anything else ("1", "yes", a typo) is refused, switch or no switch: a
        # typo would otherwise pass the render and stop the API in the container.
        raise ValueError("TURNSTILE_ENABLED must be true or false")
    # Staging keeps an unrecognised value as it was given (unchanged behaviour).
    if deployment_environment == "production":
        gaps = []
        if enabled != "true":
            gaps.append("TURNSTILE_ENABLED must be true")
        for name in ("TURNSTILE_SECRET_KEY", "AUTH_TURNSTILE_SECRET_KEY"):
            if not values.get(name, "").strip():
                gaps.append(f"{name} is required")
        if gaps and emergency_off != "true":
            raise ValueError(
                "production needs the bot check: "
                + "; ".join(gaps)
                + " (emergency only: TURNSTILE_EMERGENCY_OFF=true)"
            )
        if emergency_off == "true":
            print(
                "::warning title=Bot check emergency switch on::TURNSTILE_EMERGENCY_OFF=true:"
                " production deploys and reports ready without the bot check requirement."
                " Remove the variable as soon as the emergency is over.",
                file=sys.stderr,
            )
    return {"TURNSTILE_EMERGENCY_OFF": emergency_off, "TURNSTILE_ENABLED": enabled}


def render(config, environment, notices=None):
    required = REQUIRED_SECRETS
    values = {}
    for key in required:
        if not environment.get(key):
            raise ValueError(f"{key} is required")
        values[key] = environment[key]
    if len(values["PAYLOAD_SECRET"]) < 32:
        raise ValueError("PAYLOAD_SECRET must contain at least 32 characters")
    # Shared by the API and every web host that forwards the visitor address; the
    # API ignores a shorter value, which silently pools all visitors in one bucket.
    if len(values["TRUSTED_WEB_SECRET"]) < 32:
        raise ValueError("TRUSTED_WEB_SECRET must contain at least 32 characters")
    for key in ['WXWATCH_INGEST_TOKEN', 'WXWATCH_RECEIVER_TOKEN', 'MONITORING_PROBE_TOKEN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SENTRY_DSN', 'STORAGE_ENDPOINT_URL', 'STORAGE_REGION', 'STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY', 'STORAGE_PUBLIC_BASE_URL', 'BILLING_STRIPE_SECRET_KEY', 'BILLING_STRIPE_WEBHOOK_SECRET', 'BILLING_STRIPE_PRICE_ID', 'BILLING_STRIPE_PRICES', 'BILLING_CHECKOUT_SUCCESS_URL', 'BILLING_CHECKOUT_CANCEL_URL', 'RESEND_WEBHOOK_SECRET', 'EMAIL_RENDER_SECRET', 'NEXT_PUBLIC_POSTHOG_KEY', 'NEXT_PUBLIC_POSTHOG_HOST', 'CAP_SIGNING_CERT', 'CAP_SIGNING_KEY', 'CAP_SIGNING_KEY_REF', 'EVENTS_SSO_CLIENT_SECRET', 'WEATHER_SSO_CLIENT_SECRET', 'MBIA_SSO_CLIENT_SECRET', 'SIGNAL_SSO_CLIENT_SECRET', 'DOCS_SSO_CLIENT_SECRET', 'MBIA_CONTACT_RECIPIENT', 'BARRELS_CONTACT_RECIPIENT', 'GMS_DATA_REQUEST_RECIPIENT', 'TURNSTILE_ENABLED', 'TURNSTILE_SECRET_KEY', 'NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'AUTH_TURNSTILE_SECRET_KEY', 'NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY', 'EREGISTER_OBS_RECIPIENTS', 'EREGISTER_SEND_REQUIRE_ACCEPTED', 'WIS2BOX_S3_ENDPOINT_URL', 'WIS2BOX_S3_BUCKET', 'WIS2BOX_TOPIC_HIERARCHY', 'FLIGHTS_OPENSKY_ENABLED', 'MODELS_GUIDANCE_ENABLED', 'NASA_POWER_ENABLED', 'WIS2BOX_S3_ACCESS_KEY_ID', 'WIS2BOX_S3_SECRET_ACCESS_KEY', 'OPENSKY_CLIENT_ID', 'OPENSKY_CLIENT_SECRET', 'COPERNICUSMARINE_SERVICE_USERNAME', 'COPERNICUSMARINE_SERVICE_PASSWORD', 'CDSAPI_URL', 'CDSAPI_KEY', 'WEBPUSH_VAPID_PUBLIC_KEY', 'WEBPUSH_VAPID_PRIVATE_KEY', 'WEBPUSH_CONTACT', 'GMSDASH_SSO_CLIENT_SECRET', 'HR_SSO_CLIENT_SECRET', 'OPS_SSO_CLIENT_SECRET', 'BOOKINGS_SSO_CLIENT_SECRET', 'ACCOUNT_SSO_CLIENT_SECRET', 'BARRELS_ADMIN_SSO_CLIENT_SECRET', 'CAP_SSO_CLIENT_SECRET', 'PAYMENTS_STRIPE_SECRET_KEY', 'PAYMENTS_STRIPE_WEBHOOK_SECRET', 'PAYMENTS_STRIPE_SUCCESS_URL', 'PAYMENTS_STRIPE_CANCEL_URL', 'META_PAGE_ID', 'META_INSTAGRAM_ACCOUNT_ID', 'META_PAGE_ACCESS_TOKEN', 'SOCIAL_LINK_HOSTS', 'SOCIAL_IMAGE_HOSTS', 'CMS_DISTRIBUTION_SECRET', 'EVENTS_SCAN_SIGNING_KEY']:
        values[key] = environment.get(key, "")
    # Single sign-on (ADR-0017): staff apps can't sign in without theirs;
    # Events stays off until its secret is set.
    for key in ["GAA_ADMIN_SSO_CLIENT_SECRET", "CMS_SSO_CLIENT_SECRET", "EVENTS_SSO_CLIENT_SECRET", "WEATHER_SSO_CLIENT_SECRET", "MBIA_SSO_CLIENT_SECRET", "SIGNAL_SSO_CLIENT_SECRET", "DOCS_SSO_CLIENT_SECRET", "GMSDASH_SSO_CLIENT_SECRET", "HR_SSO_CLIENT_SECRET", "OPS_SSO_CLIENT_SECRET", "BOOKINGS_SSO_CLIENT_SECRET", "ACCOUNT_SSO_CLIENT_SECRET", "BARRELS_ADMIN_SSO_CLIENT_SECRET", "CAP_SSO_CLIENT_SECRET"]:
        if values[key] and len(values[key]) < 32:
            raise ValueError(f"{key} must contain at least 32 characters")
    # One secret per app: a leaked or shared value must not sign in to another app.
    set_secrets = [key for key in values if key.endswith("_SSO_CLIENT_SECRET") and values[key]]
    if len({values[key] for key in set_secrets}) != len(set_secrets):
        raise ValueError("Each *_SSO_CLIENT_SECRET must be different per app")
    if values["TRUSTED_WEB_SECRET"] in {values[key] for key in set_secrets} | {values["SECRET_KEY"]}:
        raise ValueError("TRUSTED_WEB_SECRET must differ from SECRET_KEY and every *_SSO_CLIENT_SECRET")
    mode = environment.get("AUTH_PRIVILEGED_MFA_MODE", "") or "disabled"
    if mode not in {"disabled", "enforce"}:
        raise ValueError("AUTH_PRIVILEGED_MFA_MODE must be disabled or enforce")
    keys = fernet_keys(environment, "AUTH_TOTP_ENCRYPTION_KEYS")
    if mode == "enforce" and not keys:
        raise ValueError("AUTH_TOTP_ENCRYPTION_KEYS is required for enforced privileged MFA")
    values["AUTH_PRIVILEGED_MFA_MODE"] = mode
    values["AUTH_TOTP_ENCRYPTION_KEYS"] = json.dumps(keys, separators=(",", ":"))
    # Secrets organisations store on the platform (public-site Turnstile secrets,
    # venue check-in secrets, webhook signing secrets). Dedicated keys, never the
    # TOTP ones. Empty is allowed: saving such a secret then answers 503.
    values["ORG_SECRET_ENCRYPTION_KEYS"] = json.dumps(
        fernet_keys(environment, "ORG_SECRET_ENCRYPTION_KEYS"), separators=(",", ":")
    )
    # Payroll payslip signing keys (docs/env.md): a dedicated secret, API only.
    values["PAYSLIP_HMAC_KEYS"] = payslip_hmac_keys(environment)
    require_distinct_secrets(values, environment)
    # The payments core runs in Stripe TEST mode only (ADR-0027): a live key must
    # never reach a deployment until the owner approves a live rail.
    stripe_key = values["PAYMENTS_STRIPE_SECRET_KEY"]
    if stripe_key and not stripe_key.startswith("sk_test_"):
        raise ValueError("PAYMENTS_STRIPE_SECRET_KEY must be a Stripe test key (sk_test_...)")
    # Half-set Stripe settings make Checkout fail at the first paid order, so the
    # four settings the adapter needs are set together or not at all, and the
    # return pages must be HTTPS.
    stripe_names = [
        "PAYMENTS_STRIPE_SECRET_KEY",
        "PAYMENTS_STRIPE_WEBHOOK_SECRET",
        "PAYMENTS_STRIPE_SUCCESS_URL",
        "PAYMENTS_STRIPE_CANCEL_URL",
    ]
    stripe_set = [name for name in stripe_names if values[name]]
    if stripe_set and len(stripe_set) != len(stripe_names):
        missing = ", ".join(name for name in stripe_names if not values[name])
        raise ValueError(f"PAYMENTS_STRIPE_* settings must be set together; missing: {missing}")
    for name in ("PAYMENTS_STRIPE_SUCCESS_URL", "PAYMENTS_STRIPE_CANCEL_URL"):
        if values[name] and not values[name].startswith("https://"):
            raise ValueError(f"{name} must be an https:// URL")
    # Shared by the API and the CMS (X-CMS-Secret). Both refuse a shorter value at start-up,
    # so the deploy preflight refuses it first, without echoing the value.
    if values["CMS_DISTRIBUTION_SECRET"] and len(values["CMS_DISTRIBUTION_SECRET"]) < 32:
        raise ValueError("CMS_DISTRIBUTION_SECRET must contain at least 32 characters")
    # Events Scan job signing key (API only). Unset is allowed: creating a Scan job then
    # answers 503. The API derives per-job device keys from it, so refuse a short value here.
    if values["EVENTS_SCAN_SIGNING_KEY"] and len(values["EVENTS_SCAN_SIGNING_KEY"]) < 32:
        raise ValueError("EVENTS_SCAN_SIGNING_KEY must contain at least 32 characters")
    # Meta account ids become URL path segments in the worker, and the worker
    # refuses to start on a malformed one, so the deploy preflight refuses it first.
    for name in ("META_PAGE_ID", "META_INSTAGRAM_ACCOUNT_ID"):
        if values[name] and not re.fullmatch(r"[0-9]{1,32}", values[name]):
            raise ValueError(f"{name} must contain numbers only")
    telemetry_enabled = environment.get("TELEMETRY_ENABLED", "")
    if telemetry_enabled not in {"", "true", "false"}:
        raise ValueError("TELEMETRY_ENABLED must be true or false")
    values["TELEMETRY_ENABLED"] = "true" if telemetry_enabled == "true" else "false"
    # Worker Sentry Cron check-ins (src/worker/cron_monitor.py). Off unless the
    # GitHub environment variable says true: each monitor may be billable.
    sentry_crons_enabled = environment.get("SENTRY_CRONS_ENABLED", "")
    if sentry_crons_enabled not in {"", "true", "false"}:
        raise ValueError("SENTRY_CRONS_ENABLED must be true or false")
    values["SENTRY_CRONS_ENABLED"] = "true" if sentry_crons_enabled == "true" else "false"
    # Daily climate newsletter digest (ADR-0052, src/worker/newsletter_digest.py).
    # Off unless the GitHub environment variable says true, so the owner can switch
    # it per environment without a code change.
    newsletter_digest_enabled = environment.get("NEWSLETTER_DIGEST_ENABLED", "")
    if newsletter_digest_enabled not in {"", "true", "false"}:
        raise ValueError("NEWSLETTER_DIGEST_ENABLED must be true or false")
    values["NEWSLETTER_DIGEST_ENABLED"] = "true" if newsletter_digest_enabled == "true" else "false"
    # Bookings self sign-up for businesses (ADR-0066, /studio/signup). Off unless the
    # GitHub environment variable says true; the API answers 404 to sign-up while off.
    self_signup_enabled = environment.get("BOOKINGS_SELF_SIGNUP_ENABLED", "")
    if self_signup_enabled not in {"", "true", "false"}:
        raise ValueError("BOOKINGS_SELF_SIGNUP_ENABLED must be true or false")
    values["BOOKINGS_SELF_SIGNUP_ENABLED"] = "true" if self_signup_enabled == "true" else "false"
    # Events ticket claim bot check (#2349). Off unless the GitHub environment
    # variable says true; the owner turns it on only once the Cloudflare site key
    # allows the events hostname, else every claim is refused.
    events_turnstile_enabled = environment.get("EVENTS_TURNSTILE_ENABLED", "")
    if events_turnstile_enabled not in {"", "true", "false"}:
        raise ValueError("EVENTS_TURNSTILE_ENABLED must be true or false")
    values["EVENTS_TURNSTILE_ENABLED"] = "true" if events_turnstile_enabled == "true" else "false"
    # Phone apps' own email-code sign-in routes (ADR-0086 step 5, #3777). On unless the
    # GitHub environment variable says false (the API then answers 410 on them).
    email_code_enabled = environment.get("PUBLIC_CLIENT_EMAIL_CODE_ENABLED", "")
    if email_code_enabled not in {"", "true", "false"}:
        raise ValueError("PUBLIC_CLIENT_EMAIL_CODE_ENABLED must be true or false")
    values["PUBLIC_CLIENT_EMAIL_CODE_ENABLED"] = "false" if email_code_enabled == "false" else "true"
    # Optional: hostnames an Events claim token may be solved on. Empty keeps the
    # API default (the production and staging Events hosts).
    events_hostnames = environment.get("EVENTS_TURNSTILE_HOSTNAMES", "").strip()
    if events_hostnames:
        hosts = [entry.strip() for entry in events_hostnames.split(",")]
        if not all(re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+", host) for host in hosts):
            raise ValueError("EVENTS_TURNSTILE_HOSTNAMES must be lower-case hostnames separated by commas")
        events_hostnames = ",".join(hosts)
    values["EVENTS_TURNSTILE_HOSTNAMES"] = events_hostnames
    values.update(wipay_settings(environment))
    values.update(cloudflare_edge(environment, values))
    values["TELEMETRY_WORKER_HEARTBEAT_URL"] = environment.get("TELEMETRY_WORKER_HEARTBEAT_URL", "")
    heartbeat = values["TELEMETRY_WORKER_HEARTBEAT_URL"]
    if heartbeat:
        try:
            url = urlparse(heartbeat)
            port = url.port
        except ValueError:
            raise ValueError("TELEMETRY_WORKER_HEARTBEAT_URL must be a Better Stack heartbeat endpoint") from None
        if (
            url.scheme != "https"
            or url.hostname not in {"uptime.betterstack.com", "incidents.betterstack.com"}
            or not url.path.startswith("/api/v1/heartbeat/")
            or not url.path.removeprefix("/api/v1/heartbeat/")
            or url.username or url.password or url.query or url.fragment
            or port not in {None, 443}
        ):
            raise ValueError("TELEMETRY_WORKER_HEARTBEAT_URL must be a Better Stack heartbeat endpoint")
    catalogue_path = Path(__file__).resolve().parents[2] / "packages/ui/src/lib/service-catalogue.json"
    catalogue = json.loads(catalogue_path.read_text())
    for service in catalogue["services"]:
        app = service["id"].upper().replace("-", "_")
        entry = service["environments"].get(config.get("ENVIRONMENT"), {})
        sentry = entry.get("sentry", {})
        secret_ref = sentry.get("secretRef")
        if secret_ref and (service["id"] not in {"elections", "auth", "admin", "gaa-admin", "docs", "gms", "cap", "gmsdash", "signal", "mbia", "events", "bookings", "account", "cms", "api", "worker"} or config.get("ENVIRONMENT") not in {"staging", "production"} or secret_ref != f"SENTRY_DSN_{config['ENVIRONMENT'].upper()}" or sentry.get("project") != f"grenmet-{config['ENVIRONMENT']}" or sentry.get("dsn")):
            raise ValueError("Invalid shared Sentry routing")
        values[f"SENTRY_DSN_{app}"] = environment.get(secret_ref, "") if secret_ref else sentry.get("dsn") or ""
    for domain in ["WXWATCH", "WXPRODUCTS", "EREGISTER", "TRANSPORT", "JANITORIAL", "CMS"]:
        user = quote(config[f"{domain}_DB_USER"], safe="")
        password = quote(values[f"{domain}_DB_PASSWORD"], safe="")
        name = quote(config[f"{domain}_DB_NAME"], safe="")
        key = (
            "CMS_DATABASE_URL"
            if domain == "CMS"
            else "EREGISTER_DATABASE_URL"
            if domain == "EREGISTER"
            else f"{domain}_DB_URL"
        )
        values[key] = f"postgresql://{user}:{password}@db:5432/{name}"
    runtime_user = config.get("FASTAPI_DB_USER", "")
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", runtime_user) or runtime_user in {values["POSTGRES_USER"], "postgres", "app", "gms_cms", "wxwatch", "wxproducts", "transport", "janitorial"}:
        raise ValueError("FASTAPI_DB_USER must be a dedicated non-administrator role")
    # The API and worker reach the weather database as the runtime login, never its owner (#3420).
    if runtime_user == config["WXPRODUCTS_DB_USER"]:
        raise ValueError("FASTAPI_DB_USER must differ from WXPRODUCTS_DB_USER")
    values["WXPRODUCTS_RUNTIME_DB_URL"] = "postgresql://{}:{}@db:5432/{}".format(
        quote(runtime_user, safe=""),
        quote(environment["FASTAPI_DB_PASSWORD"], safe=""),
        quote(config["WXPRODUCTS_DB_NAME"], safe=""),
    )
    values.update(core_postgres(config, environment))
    redis_image = environment.get("CORE_REDIS_IMAGE", "")
    if not re.fullmatch(r"redis:7-alpine@sha256:[0-9a-f]{64}", redis_image):
        raise ValueError("CORE_REDIS_IMAGE must pin an approved Redis 7 image digest")
    values["CORE_REDIS_IMAGE"] = redis_image
    address = ipaddress.ip_address(environment.get("CORE_PRIVATE_IP", ""))
    if not any(address in ipaddress.ip_network(network) for network in ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]):
        raise ValueError("CORE_PRIVATE_IP must be an RFC1918 private address")
    values["CORE_PRIVATE_IP"] = str(address)
    tag = environment.get("DEPLOY_IMAGE_TAG", "")
    if not re.fullmatch(r"sha-[0-9a-f]{40}", tag):
        raise ValueError("DEPLOY_IMAGE_TAG must be sha- followed by a full commit SHA")
    deployment_environment = config.get("ENVIRONMENT")
    if deployment_environment not in {"staging", "production"}:
        raise ValueError("ENVIRONMENT must be staging or production")
    # Staging has no password layer: Cloudflare Access is its only gate, and it works
    # only while the origin accepts Cloudflare-proxied traffic carrying the origin
    # secret. With the switch off a request could reach Traefik around Access.
    if deployment_environment == "staging" and values.get("CLOUDFLARE_PROXY_ENABLED") != "true":
        raise ValueError("CLOUDFLARE_PROXY_ENABLED must be true on staging: Cloudflare Access is its only gate and the origin gate must be on")
    values.update(bot_check(environment, values, deployment_environment))
    values.update(point_in_time_recovery(environment, deployment_environment))
    storage, legacy_used = app_storage(environment, deployment_environment)
    values.update(storage)
    if legacy_used and notices is not None:
        notices.append(("Deprecated deploy setting", storage_notice(legacy_used)))
    for key in STAGING_ONLY_SECRETS:
        users = environment.get(key, "") if deployment_environment == "staging" else ""
        if deployment_environment == "staging" and not users:
            raise ValueError(f"{key} is required")
        if users and not all(HTPASSWD_BCRYPT.fullmatch(entry) for entry in users.split(",")):
            raise ValueError(f"{key} must be comma-separated htpasswd bcrypt entries (htpasswd -nbB)")
        values[key] = users
    notification_domains = environment.get("NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS", "").strip()
    if not notification_domains and deployment_environment == "staging":
        notification_domains = "barrels.gd"
    domains = [domain.strip().lower() for domain in notification_domains.split(",")]
    if notification_domains and any(
        not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+", domain)
        for domain in domains
    ):
        raise ValueError("NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS must contain comma-separated domain names")
    values["NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS"] = ",".join(domains)
    values["NON_PRODUCTION_RECIPIENTS"] = allowed_test_recipients(environment, deployment_environment, notices)
    # Cloudflare's published Turnstile test keys (1x/2x/3x, zeros, two capital
    # letters) pass or fail every token; staging runs on them, production never (#2635).
    # TURNSTILE_EMERGENCY_OFF does not waive this: a test key is always refused.
    # All four keys are in `values` (the optional-integration list above).
    if deployment_environment == "production":
        for key in ["TURNSTILE_SECRET_KEY", "AUTH_TURNSTILE_SECRET_KEY", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY"]:
            if re.fullmatch(r"[123]x0+[A-Z]{2}", values[key].strip()):
                raise ValueError(f"{key} is a Cloudflare Turnstile test key; production needs the real key")
    values["SENTRY_RELEASE"] = tag.removeprefix("sha-")
    values.update(TAG=f"{deployment_environment}-{tag}", WEB_TAG=f"{deployment_environment}-{tag}")
    for keys in [
        ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
        ["CAP_SIGNING_CERT", "CAP_SIGNING_KEY"],
        ["STORAGE_BUCKET", "STORAGE_ACCESS_KEY_ID", "STORAGE_SECRET_ACCESS_KEY"],
        # App subscriptions (ADR-0065) need the key, the webhook secret and the
        # price map together; the single price id and the fallback return URLs
        # are optional (each organisation returns to its own studio plan page).
        ["BILLING_STRIPE_SECRET_KEY", "BILLING_STRIPE_WEBHOOK_SECRET", "BILLING_STRIPE_PRICES"],
    ]:
        if any(values.get(key) for key in keys) and not all(values.get(key) for key in keys):
            raise ValueError("Incomplete integration configuration: " + ", ".join(keys))
    stripe_key = values.get("BILLING_STRIPE_SECRET_KEY", "")
    # Live money switch (ADR-0065 "Going live"). The API reads it as a bool, so
    # true/false in any case is accepted here and written in lowercase.
    live_switch = environment.get("BILLING_STRIPE_LIVE_ENABLED", "").lower() or "false"
    if live_switch not in {"true", "false"}:
        raise ValueError("BILLING_STRIPE_LIVE_ENABLED must be true or false")
    if live_switch == "true" and deployment_environment != "production":
        raise ValueError("BILLING_STRIPE_LIVE_ENABLED must be false outside production")
    if live_switch == "true" and not stripe_key.startswith("sk_live_"):
        raise ValueError("BILLING_STRIPE_LIVE_ENABLED is true, so BILLING_STRIPE_SECRET_KEY must be a live key (sk_live_)")
    # A live key with the switch off is the rollback state (ADR-0065): it deploys,
    # and the API refuses the key, so checkout answers 503 until the switch is on.
    if deployment_environment == "production" and stripe_key.startswith("sk_live_") and live_switch != "true":
        print(
            "::warning title=Billing live switch off::live key present but live switch off:"
            " billing will refuse the key; checkout answers 503 (BILLING_STRIPE_LIVE_ENABLED=false)",
            file=sys.stderr,
        )
    values["BILLING_STRIPE_LIVE_ENABLED"] = live_switch
    if stripe_key:
        prefix = "sk_test_" if deployment_environment == "staging" else "sk_live_"
        if not stripe_key.startswith(prefix):
            raise ValueError("BILLING_STRIPE_SECRET_KEY must match the deployment environment")
        for key in ["BILLING_CHECKOUT_SUCCESS_URL", "BILLING_CHECKOUT_CANCEL_URL"]:
            if not values.get(key):
                continue
            url = urlparse(values[key])
            if url.scheme != "https" or not url.hostname or url.username or url.password:
                raise ValueError(key + " must be an HTTPS return URL")
    if values.get("BILLING_STRIPE_PRICES"):
        try:
            prices = json.loads(values["BILLING_STRIPE_PRICES"])
        except ValueError:
            raise ValueError("BILLING_STRIPE_PRICES must be a JSON object") from None
        if not isinstance(prices, dict) or not prices or not all(
            isinstance(key, str)
            and re.fullmatch(r"[a-z0-9-]+:[A-Z]{3}", key)
            and isinstance(price, str)
            and price.startswith("price_")
            for key, price in prices.items()
        ):
            raise ValueError('BILLING_STRIPE_PRICES must map "plan:CUR" to Stripe price ids (price_...)')
        values["BILLING_STRIPE_PRICES"] = json.dumps(prices, separators=(",", ":"))
    for key in ["SENTRY_DSN", "NEXT_PUBLIC_POSTHOG_HOST", "STORAGE_ENDPOINT_URL", "STORAGE_PUBLIC_BASE_URL"]:
        if values.get(key):
            url = urlparse(values[key])
            if url.scheme != "https" or not url.hostname or url.hostname in {"localhost", "127.0.0.1", "::1"}:
                raise ValueError(key + " must use a deployed HTTPS endpoint")
    values["EMAIL_RENDER_URL"] = "http://web-auth:3000" if values["EMAIL_RENDER_SECRET"] else ""
    lines = []
    for key, value in values.items():
        if any(char in value for char in ("\r\x00" if key in {"CAP_SIGNING_CERT", "CAP_SIGNING_KEY"} else "\r\n\x00")):
            raise ValueError(f"{key} must be a single line")
        # JSON string escaping matches Compose double-quoted dotenv syntax.
        # $$ prevents Compose interpolation of literal dollars in credentials.
        lines.append(f"{key}=" + json.dumps(value.replace("$", "$$"), ensure_ascii=False))
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    try:
        notices = []
        content = render(read_config(sys.argv[1]), os.environ, notices)
        destination = Path(sys.argv[2])
        destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as output:
            output.write(content)
        # Names only, never values: a log annotation and a line in the deploy summary.
        for title, notice in notices:
            print(f"::warning title={title}::{notice}")
            summary = os.environ.get("GITHUB_STEP_SUMMARY")
            if summary:
                with open(summary, "a") as handle:
                    handle.write(f"- {notice}\n")
    except (ValueError, KeyError, OSError) as error:
        # Messages contain variable names or paths only, never environment values.
        print(f"Deployment configuration rejected: {error}", file=sys.stderr)
        sys.exit(1)
