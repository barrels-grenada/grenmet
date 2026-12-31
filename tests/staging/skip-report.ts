import { appendFileSync, readFileSync } from "node:fs";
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

export interface RunCounts {
  passed: number;
  skipped: number;
  total: number;
}

/**
 * True when tests ran but none passed because every one skipped: a green run
 * that verified nothing. Shown in the job summary so it cannot pass unseen.
 */
export function allSkipped(counts: RunCounts): boolean {
  return counts.total > 0 && counts.skipped === counts.total;
}

/** The job-summary markdown (GITHUB_STEP_SUMMARY): counts, all-skipped warning and the skip report. */
export function formatSummary(counts: RunCounts, report: string): string {
  const lines = [
    "### Staging journeys: skips",
    "",
    `Passed ${counts.passed}, skipped ${counts.skipped}, total ${counts.total}.`,
  ];
  if (allSkipped(counts)) {
    lines.push(
      "",
      "**WARNING: every journey skipped. This run verified nothing.**"
    );
  }
  if (report) {
    lines.push("", "```", report, "```");
  }
  return `${lines.join("\n")}\n`;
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

/** One entry of scripts/ops/accepted-journey-skips.json. */
export interface AcceptedSkip {
  issue: number;
  journey: string;
  reviewBy: string;
}

/**
 * The written list release readiness enforces. Unreadable reads as empty: this
 * report only labels the skips, so it must never fail the journeys run.
 */
function readAccepted(file: string | undefined): AcceptedSkip[] {
  if (!file) {
    return [];
  }
  try {
    const list: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? (list as AcceptedSkip[]) : [];
  } catch {
    process.stdout.write(
      "::warning::The accepted journey skips list could not be read.\n"
    );
    return [];
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

const MAX_REVIEW_DAYS = 120;
const DAY_MS = 86_400_000;

function grenadaDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Grenada",
  }).format(now);
}

function isRealDate(text: string | undefined): boolean {
  if (!DATE.test(text ?? "")) {
    return false;
  }
  const at = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(`${text}`);
}

/** The same rules as release-readiness.mjs, so the two never disagree. */
function acceptedLabel(
  title: string,
  accepted: readonly AcceptedSkip[],
  today: string
): string {
  const valid = accepted.every(
    (item) =>
      typeof item?.journey === "string" &&
      Number.isInteger(item.issue) &&
      isRealDate(item.reviewBy)
  );
  // An unreadable date compares as neither past nor far, so it would accept all.
  const entry =
    valid && isRealDate(today)
      ? accepted.find((item) => item.journey === title)
      : undefined;
  if (!entry) {
    return "[NOT an accepted skip: release readiness will say NOT READY]";
  }
  const ahead = (Date.parse(entry.reviewBy) - Date.parse(today)) / DAY_MS;
  if (ahead < 0) {
    return `[NOT an accepted skip: review date ${entry.reviewBy} passed, #${entry.issue}]`;
  }
  return ahead > MAX_REVIEW_DAYS
    ? `[NOT an accepted skip: review date ${entry.reviewBy} is more than ${MAX_REVIEW_DAYS} days ahead, #${entry.issue}]`
    : `[accepted skip: #${entry.issue}, review by ${entry.reviewBy}]`;
}

/** The report text: skips grouped by secret, then the verdict. Empty when none skipped. */
export function formatSkipReport(
  skips: readonly SkippedJourney[],
  flags: GateFlags,
  accepted?: readonly AcceptedSkip[],
  today: string = grenadaDate()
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
      const label = accepted
        ? ` ${acceptedLabel(skip.title, accepted, today)}`
        : "";
      lines.push(`    - ${skip.title}${label}`);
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
  private readonly summaryFile: string | undefined;
  private readonly acceptedFile: string | undefined;
  private readonly skips: { reason: string; title: string }[] = [];
  private passed = 0;
  private skipped = 0;
  private total = 0;

  constructor(
    options: Partial<GateFlags> & {
      acceptedFile?: string;
      summaryFile?: string;
    } = {}
  ) {
    const flags = options;
    this.acceptedFile = options.acceptedFile;
    this.summaryFile = options.summaryFile || undefined;
    this.flags = {
      requireAccount: flags.requireAccount ?? false,
      requireAdminAccount: flags.requireAdminAccount ?? false,
    };
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.total += 1;
    if (result.status === "passed") {
      this.passed += 1;
    }
    if (result.status === "skipped") {
      this.skipped += 1;
      this.skips.push({
        reason: skipReason(test),
        title: test.titlePath().slice(1).join(" > "),
      });
    }
  }

  onEnd(): Promise<{ status: FullResult["status"] } | undefined> {
    const { flags } = this;
    const skips = secretSkips(this.skips);
    const text = formatSkipReport(
      skips,
      flags,
      readAccepted(this.acceptedFile)
    );
    if (text) {
      process.stdout.write(`\n${text}\n\n`);
    }
    const counts = {
      passed: this.passed,
      skipped: this.skipped,
      total: this.total,
    };
    if (allSkipped(counts)) {
      process.stdout.write(
        "::warning::Every staging journey skipped; this run verified nothing.\n"
      );
    }
    const { summaryFile } = this;
    if (summaryFile && (text || allSkipped(counts))) {
      appendFileSync(summaryFile, formatSummary(counts, text));
    }
    return Promise.resolve(
      gateViolations(skips, flags).length > 0 ? { status: "failed" } : undefined
    );
  }
}
