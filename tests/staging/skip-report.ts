import { appendFileSync, readFileSync } from "node:fs";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
} from "@playwright/test/reporter";

/**
 * Check every skip in the release gate (#4343). Annotations help explain a
 * skip locally but can contain private text, so never print them.
 */

export type SecretKind = "account" | "admin";

export interface SkippedJourney {
  kind: SecretKind;
  reason: string;
  title: string;
}

const NOT_SET = /\bnot set\b|\bare required\b|\bis required\b/iu;
const ADMIN_SECRET = /STAGING_ADMIN_(?:EMAIL|PASSWORD|TOTP_SECRET)/u;
const ACCOUNT_SECRET = /STAGING_E2E_(?:EMAIL|PASSWORD|TOTP_SECRET)/u;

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
  missing?: readonly string[];
  releaseGate?: boolean;
  requireAccount: boolean;
  requireAdminAccount: boolean;
}

/** The PR stack also sets STAGING_REQUIRE_ACCOUNT but uses a seeded account. */
export function stagingRequirements(env: NodeJS.ProcessEnv): GateFlags {
  const requireAccount = env.STAGING_REQUIRE_ACCOUNT === "1";
  const releaseGate =
    requireAccount &&
    env.STAGING_TARGET !== "local" &&
    env.SITE_SMOKE !== "production";
  const adminSet = Boolean(
    env.STAGING_ADMIN_EMAIL || env.STAGING_ADMIN_PASSWORD
  );
  const requireAdminAccount =
    env.STAGING_REQUIRE_ADMIN_ACCOUNT === "1" || (releaseGate && adminSet);
  const required = [
    "STAGING_E2E_EMAIL",
    "STAGING_E2E_PASSWORD",
    "STAGING_E2E_TOTP_SECRET",
  ];
  if (requireAdminAccount) {
    required.push(
      "STAGING_ADMIN_EMAIL",
      "STAGING_ADMIN_PASSWORD",
      "STAGING_ADMIN_TOTP_SECRET"
    );
  }
  return {
    requireAccount,
    requireAdminAccount,
    releaseGate,
    missing: releaseGate ? required.filter((key) => !env[key]?.trim()) : [],
  };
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
  why: string;
}

function readAccepted(file: string | undefined): AcceptedSkip[] | undefined {
  if (!file) {
    return [];
  }
  try {
    const list: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? (list as AcceptedSkip[]) : undefined;
  } catch {
    return undefined;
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

function isRealDate(text: string): boolean {
  if (typeof text !== "string" || !DATE.test(text)) {
    return false;
  }
  const at = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
}

const SHAPE_PROBLEM = "expected a journey, reason, issue and valid review date";

/** An entry that is not written properly, whatever the date. */
function isWellFormed(entry: AcceptedSkip): boolean {
  return (
    typeof entry?.journey === "string" &&
    entry.journey.trim() !== "" &&
    typeof entry.why === "string" &&
    entry.why.trim() !== "" &&
    Number.isInteger(entry.issue) &&
    isRealDate(entry.reviewBy)
  );
}

/** Why a review date no longer holds on `today`, or undefined while it does. */
function dateProblem(
  reviewBy: string,
  issue: number,
  today: string
): string | undefined {
  if (!(isRealDate(reviewBy) && isRealDate(today))) {
    return `no real review date, #${issue}`;
  }
  const ahead = (Date.parse(reviewBy) - Date.parse(today)) / DAY_MS;
  if (ahead < 0) return `review date ${reviewBy} passed, #${issue}`;
  if (ahead > MAX_REVIEW_DAYS) {
    return `review date ${reviewBy} is more than ${MAX_REVIEW_DAYS} days ahead, #${issue}`;
  }
}

function reviewProblem(entry: AcceptedSkip, today: string): string | undefined {
  if (!(isWellFormed(entry) && isRealDate(today))) {
    return SHAPE_PROBLEM;
  }
  return dateProblem(entry.reviewBy, entry.issue, today);
}

/**
 * One warning per parked product (parked-journeys.json) whose review date no
 * longer holds, judged like an accepted skip's. It warns only: the product
 * stays parked until the list is changed.
 */
export function parkedReviewWarnings(
  text: string,
  today: string = grenadaDate()
): string[] {
  const entries: { issue: number; reviewBy: string; spec: string }[] =
    JSON.parse(text);
  return entries.flatMap(({ issue, reviewBy, spec }) => {
    const problem = dateProblem(reviewBy, issue, today);
    return problem ? [`Parked product review: ${spec}: ${problem}`] : [];
  });
}

/** Writes to the job summary. A summary that cannot be written is one line, never a lost verdict. */
export function appendSummary(file: string, text: string): void {
  try {
    appendFileSync(file, text);
  } catch {
    process.stdout.write("::warning::Could not write the job summary.\n");
  }
}

function acceptedLabel(
  title: string,
  accepted: readonly AcceptedSkip[],
  today: string
): string {
  const entry = accepted.find((item) => item?.journey === title);
  if (!entry) {
    return "[NOT an accepted skip: release readiness will say NOT READY]";
  }
  const problem = reviewProblem(entry, today);
  return problem
    ? `[NOT an accepted skip: ${problem}]`
    : `[accepted skip: #${entry.issue}, review by ${entry.reviewBy}]`;
}

const REHEARSAL_HINT = "set PRINTIX_REHEARSAL=1 and PRINTIX_TOTP_FILE";

/**
 * Sorts the list's entries: those that may skip today, those whose review date
 * no longer holds, and those that are broken whether or not anything skips.
 */
function readEntries(
  entries: readonly AcceptedSkip[],
  planned: ReadonlySet<string>,
  today: string
) {
  const allowed = new Set<string>();
  const lapsed = new Map<string, string>();
  const broken: string[] = [];
  const listed = new Set<string>();
  for (const entry of entries) {
    if (!isWellFormed(entry)) {
      const name =
        typeof entry?.journey === "string" ? entry.journey : "unknown";
      broken.push(`Invalid skip for ${name} (${SHAPE_PROBLEM})`);
    } else if (listed.has(entry.journey)) {
      broken.push(`Listed twice in accepted skips: ${entry.journey}`);
    } else if (planned.has(entry.journey)) {
      listed.add(entry.journey);
      const problem = reviewProblem(entry, today);
      if (problem) {
        lapsed.set(entry.journey, problem);
      } else {
        allowed.add(entry.journey);
      }
    } else {
      broken.push(`No matching journey for accepted skip: ${entry.journey}`);
    }
  }
  return { allowed, lapsed, broken };
}

/**
 * Match against collection, including journeys that ran and passed today. A
 * review date counts only when its journey skips, so an entry left behind
 * after the journey started running cannot stop a release on its own.
 */
export function checkReleaseGate(input: {
  accepted: readonly AcceptedSkip[] | undefined;
  flags: GateFlags;
  planned: ReadonlySet<string>;
  skips: readonly { reason: string; title: string }[];
  today: string;
}): string[] {
  const { accepted, flags, planned, skips, today } = input;
  if (!flags.releaseGate) return [];
  const problems = (flags.missing ?? []).map((key) => `Missing ${key}`);
  if (!accepted) problems.push("Cannot read accepted-journey-skips.json");
  const { allowed, lapsed, broken } = readEntries(
    accepted ?? [],
    planned,
    today
  );
  problems.push(...broken);
  for (const { title, reason } of skips) {
    const kind = missingSecretKind(reason);
    const requiredAdmin =
      flags.requireAdminAccount &&
      (kind === "admin" || title.startsWith("signed-in > admin-"));
    if (!allowed.has(title) || kind === "account" || requiredAdmin) {
      const problem = lapsed.get(title);
      const note =
        problem ?? (reason.includes("PRINTIX_REHEARSAL") && REHEARSAL_HINT);
      const hint = note ? ` (${note})` : "";
      problems.push(`Required journey skipped: ${title}${hint}`);
    }
  }
  return problems;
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
      const label =
        accepted && !required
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

interface JourneyResult {
  parked: boolean;
  reason: string;
  status: string | undefined;
  title: string;
}

/** What went wrong with single journeys, beyond the skips. */
function journeyProblems(
  results: readonly JourneyResult[],
  flags: GateFlags
): string[] {
  // A run that stopped before any journey says so once, not once per journey.
  const started = results.some((result) => result.status);
  const problems =
    flags.releaseGate && !started && results.length > 0
      ? [`No journey started: ${results.length} planned journeys did not run`]
      : [];
  for (const { title, status, parked } of results) {
    if (flags.releaseGate && started && !(status || parked)) {
      problems.push(`Did not run: ${title}`);
    } else if (flags.missing?.length && status === "failed") {
      // The account fixtures throw before the journey can start.
      problems.push(`Failed journey: ${title}`);
    }
  }
  return problems;
}

/** Reads the skip annotations Playwright records for `test.skip(true, reason)`. */
export function skipReason(test: TestCase): string {
  const note = test.annotations.find((a) => a.type === "skip");
  return note?.description ?? "";
}

export interface SkipReportOptions extends Partial<GateFlags> {
  acceptedFile?: string;
  summaryFile?: string;
}

export default class SkipReport implements Reporter {
  private readonly flags: GateFlags;
  private readonly summaryFile: string | undefined;
  private readonly acceptedFile: string | undefined;
  private tests: readonly TestCase[] = [];
  private quarantined: readonly string[] = [];
  private parked: ReadonlySet<string> = new Set();

  constructor(options: SkipReportOptions = {}) {
    this.acceptedFile = options.acceptedFile;
    this.summaryFile = options.summaryFile || undefined;
    this.flags = {
      requireAccount: options.requireAccount ?? false,
      requireAdminAccount: options.requireAdminAccount ?? false,
      releaseGate: options.releaseGate,
      missing: options.missing,
    };
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.tests = suite.allTests();
    this.quarantined = config.metadata?.quarantinedJourneys ?? [];
  }

  /**
   * Names the specs of parked products (#1634): their journeys warn and do not
   * stop a release, so a skip or a journey not run there is no problem. A
   * missing credential still is.
   */
  park(specs: ReadonlySet<string>): void {
    this.parked = specs;
  }

  onEnd(): { status: FullResult["status"] } | undefined {
    const { flags, parked } = this;
    const accepted = readAccepted(this.acceptedFile);
    const today = grenadaDate();
    const results = this.tests.map((test) => ({
      parked: parked.has(test.titlePath()[2] ?? ""),
      title: test.titlePath().slice(1).join(" > "),
      reason: skipReason(test),
      status: test.results.at(-1)?.status,
    }));
    const skipped = results.filter((test) => test.status === "skipped");
    const skips = secretSkips(skipped);
    const problems = checkReleaseGate({
      accepted,
      flags,
      planned: new Set(results.map((test) => test.title)),
      skips: skipped.filter((test) => !test.parked),
      today,
    });
    const lines = [formatSkipReport(skips, flags, accepted, today)];
    if (flags.releaseGate) {
      for (const file of this.quarantined) {
        problems.push(`Quarantined: ${file}`);
      }
    }
    for (const { title, status, reason } of results) {
      if (status === "skipped" && reason.includes("PRINTIX_REHEARSAL")) {
        lines.push(`Manual rehearsal skipped (${REHEARSAL_HINT}): ${title}`);
      }
    }
    problems.push(...journeyProblems(results, flags));
    const text = [...lines, ...problems.map((p) => `FAILED: ${p}`)]
      .filter(Boolean)
      .join("\n");
    const failed =
      problems.length > 0 || gateViolations(skips, flags).length > 0;
    this.writeReport(text, {
      passed: results.filter((test) => test.status === "passed").length,
      skipped: skipped.length,
      total: results.length,
    });
    return failed ? { status: "failed" } : undefined;
  }

  private writeReport(text: string, counts: RunCounts): void {
    if (text) {
      process.stdout.write(`\n${text}\n\n`);
    }
    if (allSkipped(counts)) {
      process.stdout.write(
        "::warning::Every staging journey skipped; this run verified nothing.\n"
      );
    }
    const { summaryFile } = this;
    if (summaryFile && (text || allSkipped(counts))) {
      appendSummary(summaryFile, formatSummary(counts, text));
    }
  }
}
