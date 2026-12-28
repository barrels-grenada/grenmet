#!/usr/bin/env python3
"""Cloudflare cache rules for one environment: static assets and public storm feeds.

Owner-run only; nothing calls this automatically. Idempotent: it rewrites only
the rules it owns (ref `grenmet-<environment>-*`) in the zone's
http_request_cache_settings phase and keeps every other rule as it is.

    export CLOUDFLARE_API_TOKEN=...   # Zone > Cache Rules > Edit, for barrels.gd only; never commit it
    export CLOUDFLARE_ZONE_ID=...     # Cloudflare dashboard > barrels.gd > Overview (right column)
    python3 scripts/production/cloudflare-cache-rules.py --environment staging            # plan
    python3 scripts/production/cloudflare-cache-rules.py --environment staging --apply    # change
    python3 scripts/production/cloudflare-cache-rules.py --environment staging --remove --apply

Rules run in order and a later match wins, so the five rules are:
  1. every host of the environment: do not cache (Cloudflare would otherwise cache
     some file extensions, PDFs and spreadsheets included, on any host);
  2. public hosts: /_next/static/ and static asset extensions may be cached, but
     only when the origin's Cache-Control says so (no header: not cached, not
     even with Cloudflare's default TTLs), with Cache Deception Armor;
  3. /sw.js on the phone-app hosts (cloudflare-hosts.json `phoneApps`) is never cached, so a new
     service worker reaches phones at once (the apps also send `no-cache` for it in `_headers`);
  4. bypass again for the API and staff hosts, any /api/ path, /desk and /auth/ paths, and any request
     carrying a session cookie (every app's cookie ends in `_session`, plus the
     CMS's `payload-token`);
  5. the reviewed storm exception (owner decision 2026-11-15): signed-out GET
     requests for the public weather feeds in STORM_PATHS may be cached again,
     only when the origin's Cache-Control says so (each handler sends
     s-maxage=60 or less); never with a session cookie, an Authorization header
     or an Origin header (cross-origin calls get per-origin CORS headers), except the flight board,
     which is cached per Origin (the default cache key includes Origin; the API sends Vary: Origin).
Runbooks: docs/operations/cloudflare-proxy.md, docs/operations/cloudflare-storm-cache.md.
"""

import argparse
import importlib.util
import json
import sys
from pathlib import Path


def _sibling(name):
    """Load scripts/production/<name>.py, wherever this script is run or loaded from."""
    spec = importlib.util.spec_from_file_location(name, Path(__file__).resolve().with_name(f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_rules = _sibling("cloudflare_rulesets")
PRIVATE_HOSTS, PUBLIC_HOSTS = _rules.PRIVATE_HOSTS, _rules.PUBLIC_HOSTS
base_domain, host_set, sync = _rules.base_domain, _rules.host_set, _rules.sync
phone_app_hosts = _rules.phone_app_hosts

PHASE = "http_request_cache_settings"
# Every app's session cookie is `<app>_session` (also `_session_sso` and
# `_session_notice`, packages/auth); Payload's own admin cookie is payload-token.
STAFF_PATHS = ("/desk", "/auth/")
SESSION_COOKIE_MARKERS = ("_session", "payload-token")
STATIC_EXTENSIONS = (
    "css", "js", "mjs", "woff", "woff2", "ttf", "otf", "ico",
    "png", "jpg", "jpeg", "gif", "webp", "avif", "svg",
)

# The storm exception (owner decision 2026-11-15): public, same-for-everyone
# weather feeds that Cloudflare may serve for about a minute. Each entry is
# (host prefix, exact paths, path prefixes). Every route under these paths is a
# signed-out GET with no per-user content. The origin opts each response in with
# s-maxage of 60 seconds or less (apps/web/gms/src/lib/storm-cache.ts,
# apps/api/fastapi/src/cap/router.py, apps/api/fastapi/src/wxwatch/public_router.py);
# a response without Cache-Control, an error or a no-store answer is never stored.
STORM_PATHS = (
    # Feeds only, never HTML pages: Next.js serves an RSC payload and an HTML page at
    # the same URL and Cloudflare ignores Vary, so caching /alerts could hand a
    # payload to every visitor (review of #1514).
    ("weather", ("/api/alerts/rss", "/api/alerts/geojson"), ("/api/satellite/",)),
    # The flight board (#3570): public, the same for everyone, s-maxage=120 with
    # stale-while-revalidate=300 from the origin. The query (airport) stays in the cache key.
    ("api", ("/api/v1/flights/board",), ("/api/cap/", "/api/v1/wxwatch/public/")),
)
# The one storm path a browser may call cross-origin and still use the edge cache: the response
# is the same for everyone but carries per-origin CORS headers, so Origin joins the cache key.
ORIGIN_KEYED_PATH = "/api/v1/flights/board"
# A request carrying any of these headers is never served from or stored in the cache.
STORM_BYPASS_HEADERS = ("authorization", "origin", "rsc", "next-router-prefetch", "next-router-state-tree")


def storm_expression(domain):
    """Signed-out GET requests for STORM_PATHS on this environment's hosts, nothing else."""
    hosts = []
    for prefix, exact, starts in STORM_PATHS:
        paths = [f'http.request.uri.path eq "{path}"' for path in exact]
        paths += [f'starts_with(http.request.uri.path, "{path}")' for path in starts]
        hosts.append(f'(http.host eq "{prefix}.{domain}" and ({" or ".join(paths)}))')
    cookies = " or ".join(f'http.cookie contains "{marker}"' for marker in SESSION_COOKIE_MARKERS)
    def header_bypass(name):
        present = f'any(lower(http.request.headers.names[*])[*] == "{name}")'
        if name == "origin":
            # The flight board is called from MBIA's browser, which always sends Origin: it
            # is cached per Origin instead (the default cache key, which includes Origin; the API
            # sends Vary: Origin).
            return f'({present} and not http.request.uri.path eq "{ORIGIN_KEYED_PATH}")'
        return present

    headers = " or ".join(header_bypass(name) for name in STORM_BYPASS_HEADERS)
    return f'(http.request.method eq "GET") and ({" or ".join(hosts)}) and not ({cookies} or {headers})'


def rules(environment):
    domain = base_domain(environment)
    every = host_set(PUBLIC_HOSTS + PRIVATE_HOSTS, domain)
    public = host_set(PUBLIC_HOSTS, domain)
    private = host_set(PRIVATE_HOSTS, domain)
    extensions = "{" + " ".join(f'"{ext}"' for ext in STATIC_EXTENSIONS) + "}"
    cookies = " or ".join(f'http.cookie contains "{marker}"' for marker in SESSION_COOKIE_MARKERS)
    # Staff pages that share a public host (the CAP warning desk on cap.*): named
    # here as well as covered by the session-cookie test, so a signed-out sign-in
    # step can never be cached either.
    staff_paths = " or ".join(
        f'starts_with(http.request.uri.path, "{path}")' for path in STAFF_PATHS
    )
    ref = f"grenmet-{environment}"
    phone = host_set(phone_app_hosts(), domain)
    return [
        {
            "ref": f"{ref}-default-no-cache",
            "description": f"GrenMet {environment}: nothing is cached unless a later rule allows it",
            "expression": f"(http.host in {every})",
            "action": "set_cache_settings",
            "action_parameters": {"cache": False},
            "enabled": True,
        },
        {
            "ref": f"{ref}-static-assets",
            "description": f"GrenMet {environment}: static assets on public hosts, only when the origin marks them cacheable",
            "expression": (
                f"(http.host in {public}) and (starts_with(http.request.uri.path, \"/_next/static/\") "
                f"or http.request.uri.path.extension in {extensions})"
            ),
            "action": "set_cache_settings",
            "action_parameters": {
                "cache": True,
                # Use Cache-Control when present, never cache when absent.
                "edge_ttl": {"mode": "bypass_by_default"},
                "browser_ttl": {"mode": "bypass_by_default"},
                "cache_key": {"cache_deception_armor": True},
            },
            "enabled": True,
        },
        {
            "ref": f"{ref}-service-worker",
            "description": f"GrenMet {environment}: /sw.js on the phone-app hosts is never cached",
            "expression": f'(http.host in {phone} and http.request.uri.path eq "/sw.js")',
            "action": "set_cache_settings",
            "action_parameters": {"cache": False},
            "enabled": True,
        },
        {
            "ref": f"{ref}-never-cache-private",
            "description": f"GrenMet {environment}: never cache the API, staff hosts, /api/ paths or signed-in requests",
            "expression": (
                f"(http.host in {private}) or (http.host in {every} and "
                f"(starts_with(http.request.uri.path, \"/api/\") or {staff_paths} or {cookies}))"
            ),
            "action": "set_cache_settings",
            "action_parameters": {"cache": False},
            "enabled": True,
        },
        {
            "ref": f"{ref}-storm-feeds",
            "description": (
                f"GrenMet {environment}: public weather feeds for about a minute, "
                "signed-out GETs only (owner decision 2026-11-15)"
            ),
            "expression": storm_expression(domain),
            "action": "set_cache_settings",
            "action_parameters": {
                "cache": True,
                # The origin's s-maxage (60 s or less) is the edge time; no header, no cache.
                "edge_ttl": {"mode": "bypass_by_default"},
                "browser_ttl": {"mode": "bypass_by_default"},
                # Only the flight board is ever stored with an Origin. The default cache
                # key already includes the Origin header; a custom key could not (headers
                # in a custom key are Enterprise only).
            },
            "enabled": True,
        },
    ]


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--environment", required=True, choices=["staging", "production"])
    parser.add_argument("--apply", action="store_true", help="write the rules (default: print the plan)")
    parser.add_argument("--remove", action="store_true", help="rollback: delete this environment's rules")
    parser.add_argument("--print", action="store_true", help="print this environment's rules as JSON and exit")
    parser.add_argument("--live-file", help="plan against a saved copy of the zone's rules; reads no API, writes nothing")
    args = parser.parse_args(argv)

    managed = [] if args.remove else rules(args.environment)
    if args.print:
        print(json.dumps(managed, indent=2))
        return 0
    return sync(PHASE, args.environment, managed, args.apply, "cache rules", 10, live_file=args.live_file)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, TypeError, OSError, RuntimeError, KeyError) as error:
        print(f"Cache rules refused: {error}", file=sys.stderr)
        sys.exit(1)
