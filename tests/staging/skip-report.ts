import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

/**
 * Names the journeys that skipped for a missing secret, and why (#4343).
 *
 * The specs already throw when `STAGING_REQUIRE_ACCOUNT=1` (or
 * `STAGING_REQUIRE_ADMIN_ACCOUNT=1`) and the account is missing. This reporter
 * is the second line: a skip whose reason names a required secret fails the run
 * even if a spec forgot to throw, and every run prints which journeys skipped
 * for secrets so a quiet green run cannot hide them.
 */

export type SecretKind = "account" | "admin";

export interface SkippedJourney {
  kind: SecretKind;
  reason: string;
  title: string;
}

const NOT_SET = /\bnot set\b|\bare required\b|\bis required\b/iu;
const ADMIN_SECRET = /STAGING_ADMIN_(?:EMAIL|PASSWORD|TOTP_SECRET)/u;
const ACCOUNT_SECRET = /STAGING_E2E_(?:EMAIL|PASSWORD)/u;

/** Which secret a skip reason says is missing, or undefined for any other skip. */
export function missingSecretKind(reason: string): SecretKind | undefined {
  if (!NOT_SET.test(reason)) {
    return undefined;
  }
  if (ADMIN_SECRET.test(reason)) {
    return "admin";
  }
  if (ACCOUNT_SECRET.test(reason)) {
    return "account";
  }
  return undefined;
}

/** Skipped tests whose reason is a missing secret; other skips are not listed. */
export function secretSkips(
  skips: readonly { reason: string; title: string }[]
): SkippedJourney[] {
  const found: SkippedJourney[] = [];
  for (const skip of skips) {
    const kind = missingSecretKind(skip.reason);
    if (kind) {
      found.push({ ...skip, kind });
    }
  }
  return found;
}

export interface GateFlags {
  requireAccount: boolean;
  requireAdminAccount: boolean;
}

/** The skips the run must not have: those whose secret the run says is required. */
export function gateViolations(
  skips: readonly SkippedJourney[],
  flags: GateFlags
): SkippedJourney[] {
  return skips.filter(
    (skip) =>
      (skip.kind === "account" && flags.requireAccount) ||
      (skip.kind === "admin" && flags.requireAdminAccount)
  );
}

/** The report text: skips grouped by secret, then the verdict. Empty when none skipped. */
export function formatSkipReport(
  skips: readonly SkippedJourney[],
  flags: GateFlags
): string {
  if (skips.length === 0) {
    return "";
  }
  const lines = [`Journeys skipped for a missing secret: ${skips.length}`];
  for (const kind of ["account", "admin"] as const) {
    const group = skips.filter((skip) => skip.kind === kind);
    if (group.length === 0) {
      continue;
    }
    const required =
      kind === "account" ? flags.requireAccount : flags.requireAdminAccount;
    lines.push(
      `  ${kind === "account" ? "STAGING_E2E_EMAIL / STAGING_E2E_PASSWORD" : "STAGING_ADMIN_EMAIL / STAGING_ADMIN_PASSWORD"} (${group.length}, ${required ? "REQUIRED in this run: the run fails" : "not required in this run"}):`
    );
    for (const skip of group) {
      lines.push(`    - ${skip.title}`);
    }
  }
  const violations = gateViolations(skips, flags);
  if (violations.length > 0) {
    lines.push(
      `FAILED: ${violations.length} journey(s) skipped although their secret is required.`
    );
  }
  return lines.join("\n");
}

/** Reads the skip annotations Playwright records for `test.skip(true, reason)`. */
export function skipReason(test: TestCase): string {
  const note = test.annotations.find((a) => a.type === "skip");
  return note?.description ?? "";
}

export default class SkipReport implements Reporter {
  private readonly flags: GateFlags;
  private readonly skips: { reason: string; title: string }[] = [];

  constructor(flags: Partial<GateFlags> = {}) {
    this.flags = {
      requireAccount: flags.requireAccount ?? false,
      requireAdminAccount: flags.requireAdminAccount ?? false,
    };
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === "skipped") {
      this.skips.push({
        reason: skipReason(test),
        title: test.titlePath().slice(1).join(" > "),
      });
    }
  }

  onEnd(): Promise<{ status: FullResult["status"] } | undefined> {
    const { flags } = this;
    const skips = secretSkips(this.skips);
    const text = formatSkipReport(skips, flags);
    if (text) {
      process.stdout.write(`\n${text}\n\n`);
    }
    return Promise.resolve(
      gateViolations(skips, flags).length > 0 ? { status: "failed" } : undefined
    );
  }
}
