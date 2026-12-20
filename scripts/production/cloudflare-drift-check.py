#!/usr/bin/env python3
"""Read-only check that the live Cloudflare rules name the hosts the repository expects.

For every rule the owner-run scripts manage (cloudflare-redirect-rules.py,
cloudflare-origin-header.py, cloudflare-cache-rules.py), this takes the hosts the
script's own builder puts in the rule's expression, finds the same rule in the live
zone (by ref, or by description for the adopted redirect rules), and reports hosts
missing from it and hosts live that the repository does not list. A rule absent from
the zone is reported as missing in full. Nothing is written: only GET requests are made.

    export CLOUDFLARE_API_TOKEN=...   # read-only: Zone > Zone Rulesets (or Transform, Cache, Redirect Rules) > Read
    export CLOUDFLARE_ZONE_ID=...
    python3 scripts/production/cloudflare-drift-check.py                 # exit 1 on drift
    python3 scripts/production/cloudflare-drift-check.py --live-file rules.json   # offline

--live-file takes {"<phase>": [rules]} (a saved copy of each phase's entrypoint rules).
Run by .github/workflows/cloudflare-drift.yml. Record: docs/operations/cloudflare-proxy.md.
"""

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

# A quoted bare hostname inside a rule expression: not a path ("/sw.js"), not a
# suffix (".barrels.gd"), not a file extension ("css").
HOST_TOKEN = re.compile(r'"([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+)"')
ORIGIN_MASK = "<CLOUDFLARE_ORIGIN_SECRET>"
ENVIRONMENTS = ("production", "staging")


def _sibling(name, filename=None):
    """Load scripts/production/<name>.py, wherever this script is run or loaded from."""
    path = Path(__file__).resolve().with_name(filename or f"{name}.py")
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def hosts_in(expression):
    """The set of bare hostnames quoted in a rule expression."""
    return set(HOST_TOKEN.findall(expression or ""))


def find_live(managed, live_rules):
    """The live rule that is this managed rule: same ref, else same description."""
    for key in ("ref", "description"):
        for rule in live_rules:
            if managed.get(key) and rule.get(key) == managed[key]:
                return rule
    return None


def compare(managed_rules, live_rules):
    """Findings, one per rule with a difference: (ref, missing hosts, extra hosts, rule_absent)."""
    findings = []
    for managed in managed_rules:
        live = find_live(managed, live_rules)
        wanted = hosts_in(managed.get("expression"))
        if live is None:
            findings.append((managed["ref"], sorted(wanted), [], True))
            continue
        present = hosts_in(live.get("expression"))
        if wanted != present:
            findings.append((managed["ref"], sorted(wanted - present), sorted(present - wanted), False))
    return findings


def desired_by_phase():
    """{phase: [(label, managed rules)]} from the three scripts' own builders."""
    redirect = _sibling("cloudflare-redirect-rules")
    header = _sibling("cloudflare-origin-header")
    cache = _sibling("cloudflare-cache-rules")
    return {
        redirect.PHASE: [("redirect", redirect.rules())],
        header.PHASE: [(f"origin header ({env})", header.rules(env, ORIGIN_MASK)) for env in ENVIRONMENTS],
        cache.PHASE: [(f"cache ({env})", cache.rules(env)) for env in ENVIRONMENTS],
    }


def live_rules_of(phase, rulesets, live_file):
    if live_file is not None:
        return live_file.get(phase) or []
    token, zone = rulesets.credentials()
    path = f"/zones/{zone}/rulesets/phases/{phase}/entrypoint"
    return rulesets.call("GET", path, token)["result"].get("rules") or []


def report(desired, fetch):
    """(lines, drifted). `fetch(phase)` returns the live rules of a phase."""
    lines, drifted = [], False
    for phase, groups in desired.items():
        live = fetch(phase)
        for label, managed in groups:
            findings = compare(managed, live)
            if not findings:
                lines.append(f"ok      {label}: {len(managed)} rule(s) match ({phase})")
                continue
            drifted = True
            for ref, missing, extra, absent in findings:
                what = "rule absent from the live zone; " if absent else ""
                lines.append(
                    f"DRIFT   {label} {ref}: {what}missing live: {', '.join(missing) or 'none'}; "
                    f"extra live: {', '.join(extra) or 'none'}"
                )
    return lines, drifted


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--live-file", help='JSON {"<phase>": [rules]}; reads no API')
    args = parser.parse_args(argv)
    rulesets = _sibling("cloudflare_rulesets")
    live_file = json.loads(Path(args.live_file).read_text()) if args.live_file else None
    lines, drifted = report(desired_by_phase(), lambda phase: live_rules_of(phase, rulesets, live_file))
    print("\n".join(lines))
    if drifted:
        print("\nLive Cloudflare rules differ from the repository. Plan with the owner scripts "
              "(cloudflare-*-rules.py, no --apply) and apply, or update cloudflare-hosts.json.")
    return 1 if drifted else 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, TypeError, OSError, RuntimeError, KeyError) as error:
        print(f"Cloudflare drift check refused: {error}", file=sys.stderr)
        sys.exit(2)
