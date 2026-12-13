#!/usr/bin/env python3
"""Cloudflare Redirect Rules of the barrels.gd zone, kept in the repository.

Owner-run only; nothing calls this automatically. Idempotent: it owns three rules in
the zone's http_request_dynamic_redirect phase, in this order, and keeps every other
rule where it is. A rule made in the dashboard before this script (same description,
or a babydoll redirect) is adopted: replaced in place, not duplicated.

  1. babydoll.barrels.gd -> https://babydollbeautybar.com (301, path and query kept)
  2. www.barrels.gd -> https://barrels.gd (301, path and query kept; the dashboard template)
  3. every other *.barrels.gd host not on the allowlist -> https://barrels.gd/ (302, no query),
     except /.well-known/, which must reach the origin for certificate challenges.

The allowlist comes from one place: the Traefik routers in cloudflare_rulesets.py plus
cloudflare-hosts.json, for both environments. Record: docs/operations/cloudflare-proxy.md
("Dashboard-only rules" before this script) and docs/deployment.md ("Unbuilt and unknown hosts").

    export CLOUDFLARE_API_TOKEN=...   # Zone > Single Redirect > Edit, barrels.gd only; never commit it
    export CLOUDFLARE_ZONE_ID=...
    python3 scripts/production/cloudflare-redirect-rules.py                       # plan (reads the zone)
    python3 scripts/production/cloudflare-redirect-rules.py --live-file zone.json # plan offline, no token
    python3 scripts/production/cloudflare-redirect-rules.py --print               # the rules as JSON
    python3 scripts/production/cloudflare-redirect-rules.py --apply               # write (owner)

--live-file takes a saved copy of the zone's rules (the API answer, a ruleset or a bare list)
and can never write.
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
PHASE = "http_request_dynamic_redirect"
APEX = "barrels.gd"
STAGING_APEX = "staging.barrels.gd"
BABYDOLL_TARGET = "https://babydollbeautybar.com"
HOMEPAGE = "https://barrels.gd/"
WWW_DESCRIPTION = "Redirect from WWW to root [Template]"
UNKNOWN_DESCRIPTION = "Unbuilt and unknown hosts to the Barrels homepage"
BABYDOLL_DESCRIPTION = "babydoll.barrels.gd to babydollbeautybar.com"


def allowlist():
    """Every host the edge lets through to its origin: production then staging."""
    return [f"{name}.{APEX}" for name in _rules.edge_hosts("production")] + [
        f"{name}.{STAGING_APEX}" for name in _rules.edge_hosts("staging")
    ]


def keep_path(target):
    return {
        "from_value": {
            "status_code": 301,
            "target_url": {"expression": f'concat("{target}", http.request.uri.path)'},
            "preserve_query_string": True,
        }
    }


def rules():
    hosts = "{" + " ".join(f'"{host}"' for host in allowlist()) + "}"
    return [
        {
            "ref": "grenmet-zone-babydoll",
            "description": BABYDOLL_DESCRIPTION,
            "expression": f'(http.host eq "babydoll.{APEX}")',
            "action": "redirect",
            "action_parameters": keep_path(BABYDOLL_TARGET),
            "enabled": True,
            "adopt": [f"babydoll.{APEX}"],
        },
        {
            "ref": "grenmet-zone-www-to-root",
            "description": WWW_DESCRIPTION,
            "expression": f'(http.host eq "www.{APEX}")',
            "action": "redirect",
            "action_parameters": keep_path(f"https://{APEX}"),
            "enabled": True,
            "adopt": [f"www.{APEX}"],
        },
        {
            "ref": "grenmet-zone-unknown-hosts",
            "description": UNKNOWN_DESCRIPTION,
            "expression": (
                f'(ends_with(http.host, ".{APEX}") '
                'and not starts_with(http.request.uri.path, "/.well-known/") '
                f"and not http.host in {hosts})"
            ),
            "action": "redirect",
            "action_parameters": {
                "from_value": {
                    "status_code": 302,
                    "target_url": {"value": HOMEPAGE},
                    "preserve_query_string": False,
                }
            },
            "enabled": True,
        },
    ]


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="write the rules (default: print the plan)")
    parser.add_argument("--print", action="store_true", help="print the rules as JSON and exit")
    parser.add_argument("--live-file", help="plan against a saved copy of the zone's rules; reads no API, writes nothing")
    args = parser.parse_args(argv)
    managed = rules()
    if args.print:
        print(json.dumps([{k: v for k, v in rule.items() if k != "adopt"} for rule in managed], indent=2))
        return 0
    return _rules.sync_zone(PHASE, managed, args.apply, "redirect rules", 10, live_file=args.live_file)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, TypeError, OSError, RuntimeError, KeyError) as error:
        print(f"Redirect rules refused: {error}", file=sys.stderr)
        sys.exit(1)
