#!/usr/bin/env python3
"""Offline eval of the plain-language TAF/METAR summary against real-format fixtures.

THIS MAKES BILLED CALLS (one per fixture, about 2 US cents each) and refuses to run
without ``--i-accept-cost``. It is never run by CI or by the test suite; the owner runs
it by hand, once, before switching the feature on, and after any change to the prompt
or the model:

    cd apps/api/fastapi
    AVIATIONMET_ANTHROPIC_API_KEY=... uv run --frozen --package fast-back \
        python scripts/eval_taf_summary.py --i-accept-cost

For every fixture in ``tests/fixtures/tgpy_reports.json`` (or, with ``--corpus N``, an
evenly spread sample of N real TGPY pairs from ``tests/fixtures/aviation_corpus``) it
asks the model for a summary and checks that every number in it appears in the source
reports, that no advice wording is used, that no weather phenomenon is invented or left
out, and that the headline is within its limit (the same check the live route applies,
``src.aviationmet.summary_check``). It prints one line per
fixture and exits 1 if any fails. Nothing is stored and no API route is involved.
"""

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

FIXTURES = (
    Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "tgpy_reports.json"
)
#: Upper bound used only for the warning printed before the run.
MAX_COST_PER_CALL_USD = 0.09


def _parse() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--i-accept-cost",
        action="store_true",
        help="required: confirms you know this makes billed API calls",
    )
    parser.add_argument(
        "--corpus",
        type=int,
        metavar="N",
        help="use N evenly spread real TGPY TAF and METAR pairs instead of the fixtures",
    )
    return parser.parse_args()


def _corpus_sample(count: int) -> list[dict[str, str]]:
    # Only the eval touches the test helpers; the app never imports them.
    from tests.aviationmet.corpus_pairs import pairs

    cases = pairs()
    step = max(len(cases) // max(count, 1), 1)
    return cases[::step][:count]


async def _run(cases: list[dict[str, str]], api_key: str) -> int:
    # Imported here so that --help and the refusal never import the SDK.
    from src.aviationmet import summary_check, summary_client

    failures = 0
    for case in cases:
        result = await summary_client.generate(
            api_key=api_key, taf=case["taf"], metar=case["metar"]
        )
        if result.text is None:
            print(f"FAIL {case['name']}: no summary ({result.outcome})")
            failures += 1
            continue
        reason = summary_check.rejection_reason(
            result.text, taf=case["taf"], metar=case["metar"]
        )
        if reason is not None:
            print(f"FAIL {case['name']}: {reason}")
            print(f"     {result.text.model_dump_json()}")
            failures += 1
        else:
            print(f"ok   {case['name']}: {result.text.headline}")
    print(f"{len(cases) - failures}/{len(cases)} passed")
    return 1 if failures else 0


def main() -> int:
    args = _parse()
    cases = (
        _corpus_sample(args.corpus) if args.corpus else json.loads(FIXTURES.read_text())
    )
    if not args.i_accept_cost:
        print(
            f"Refusing to run: this makes {len(cases)} billed Anthropic API calls "
            f"(at most about ${len(cases) * MAX_COST_PER_CALL_USD:.2f}). "
            "Pass --i-accept-cost to run it.",
            file=sys.stderr,
        )
        return 2
    api_key = os.environ.get("AVIATIONMET_ANTHROPIC_API_KEY", "").strip()
    if not api_key:
        print(
            "AVIATIONMET_ANTHROPIC_API_KEY is not set in the environment.",
            file=sys.stderr,
        )
        return 2
    return asyncio.run(_run(cases, api_key))


if __name__ == "__main__":
    raise SystemExit(main())
