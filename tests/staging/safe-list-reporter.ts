import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from "@playwright/test/reporter";
import {
  judgeRun,
  PARKED_WARNING,
  parkedSpecs,
} from "../../scripts/ops/parked-journeys.mjs";
import type { SkipReportOptions } from "./skip-report.ts";
import SkipReport, {
  appendSummary,
  parkedReviewWarnings,
} from "./skip-report.ts";

/**
 * The line reporter of the staging journeys: Playwright's `list` with the
 * failure detail of the signed-in project withheld (#3535, #4537 review).
 *
 * The built-in `list` prints each failure's whole message: matcher diffs, the
 * call log, a code frame and any page snapshot. For a signed-in journey that
 * can hold a staff name or email, and the CI log of this public repository is
 * readable by anyone. Playwright takes one reporter list for every project, so
 * this reporter makes the choice per test: the signed-in project prints the
 * first line of each error only (the spec's own fixed `message`, which
 * artifact-guard.test.mjs requires to be a string literal). Every other
 * project keeps the full message, stack and code snippet, and the failures are
 * listed again at the end of the run. A run-level error (not tied to a test)
 * is cut to its first line whenever a signed-in test is in the run.
 *
 * Before the verdict it prints one `journey counts` line. Release readiness
 * reads it and refuses a log whose listed skips do not match the count.
 *
 * Journeys of parked products (scripts/ops/parked-journeys.json, #1634) warn
 * and do not stop a release: when they are the only thing wrong, this reporter
 * turns the failed run into a passed one. Each failure is printed by name as
 * "warning, parked product" and every parked journey is in the job summary.
 */

/** The projects whose failure detail is withheld: those that sign in. */
export const WITHHELD_PROJECTS: ReadonlySet<string> = new Set(["signed-in"]);

const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "gu");
const FIRST_LINE_MAX = 160;
const NEWLINE = /\n/gu;

type ErrorLike = Pick<TestError, "message"> &
  Partial<Pick<TestError, "snippet" | "stack">>;

/**
 * The text printed for one error. A withheld one is its first line only; any
 * other keeps what `list` printed: the stack (which holds the message and the
 * location) and the code snippet.
 */
export function formatError(error: ErrorLike, withheld: boolean): string {
  const message = (error.message ?? "").replace(ANSI, "");
  if (withheld) {
    const first = message.split("\n", 1)[0] ?? "";
    return `${first.slice(0, FIRST_LINE_MAX)}\n(details withheld: this journey signs in)`;
  }
  const stack = (error.stack ?? "").replace(ANSI, "");
  const snippet = (error.snippet ?? "").replace(ANSI, "");
  const body = stack.includes(message) ? stack : `${message}\n${stack}`;
  return (
    snippet && !body.includes(snippet) ? `${body}\n${snippet}` : body
  ).trim();
}

interface Attempt {
  errors: readonly ErrorLike[];
  project: string;
  retry: number;
  status: string;
  title: string;
}

/** The one-line result of an attempt, printed as it finishes. */
export function formatHead(input: Attempt): string {
  const attempt = input.retry > 0 ? ` (retry #${input.retry})` : "";
  const status = input.status === "passed" ? "ok" : input.status;
  return `${status} [${input.project}] ${input.title}${attempt}`;
}

/** The result line followed by each error, indented. */
export function formatResult(input: Attempt): string {
  const head = formatHead(input);
  if (input.status === "passed" || input.status === "skipped") {
    return head;
  }
  const withheld = WITHHELD_PROJECTS.has(input.project);
  const body = input.errors
    .map(
      (error) => `  ${formatError(error, withheld).replace(NEWLINE, "\n  ")}`
    )
    .join("\n");
  return body ? `${head}\n${body}` : head;
}

function projectOf(test: TestCase): string {
  return test.parent.project()?.name ?? "";
}

/** The list's parked specs; a missing option or file parks nothing. */
function readParked(
  file: string | undefined,
  specDir: string
): ReadonlySet<string> {
  if (!file) {
    return new Set();
  }
  try {
    const text = readFileSync(file, "utf8");
    const parked = parkedSpecs(text, (spec: string) =>
      existsSync(join(specDir, spec))
    );
    if (parked.size === 0) {
      process.stdout.write(
        "::warning::The parked journeys list is not valid: every journey blocks.\n"
      );
    } else {
      for (const warning of parkedReviewWarnings(text)) {
        process.stdout.write(`::warning::${warning}\n`);
      }
    }
    return parked;
  } catch {
    process.stdout.write(
      "::warning::The parked journeys list could not be read: every journey blocks.\n"
    );
    return new Set();
  }
}

/** A test's spec file: the third part of its title path, after root and project. */
const specOf = (test: TestCase): string => test.titlePath()[2] ?? "";
const titleOf = (test: TestCase): string =>
  test.titlePath().slice(1).join(" > ");

export default class SafeListReporter implements Reporter {
  private withholdsAny = false;
  private readonly out = process.stdout;
  private readonly err = process.stderr;
  private readonly prints = true;
  private listed = "";
  private ended = 0;
  private readonly failures: Attempt[] = [];
  /** The last result of each test that ran or was skipped. */
  private readonly finals = new Map<string, "other" | "passed" | "skipped">();
  private quarantined: readonly string[] = [];
  private planned = 0;
  private tests: readonly TestCase[] = [];
  private parked: ReadonlySet<string> = new Set();
  private warned: readonly string[] = [];
  private failOnFlaky = false;
  private runError = false;
  private readonly parkedFile: string | undefined;
  private readonly summaryFile: string | undefined;
  private readonly skipReport?: SkipReport;

  constructor(
    options: {
      parkedFile?: string;
      skips?: SkipReportOptions;
      summaryFile?: string;
    } = {}
  ) {
    this.parkedFile = options.parkedFile;
    this.summaryFile = options.summaryFile || undefined;
    if (options.skips) this.skipReport = new SkipReport(options.skips);
  }

  printsToStdio(): boolean {
    return this.prints;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.skipReport?.onBegin(config, suite);
    const tests = suite.allTests();
    this.planned = tests.length;
    this.tests = tests;
    this.parked = readParked(this.parkedFile, config.rootDir);
    this.failOnFlaky = Boolean(config.failOnFlakyTests);
    this.quarantined = config.metadata?.quarantinedJourneys ?? [];
    this.withholdsAny = tests.some((test) =>
      WITHHELD_PROJECTS.has(projectOf(test))
    );
    // With --list no test runs: onEnd prints this like the built-in reporter
    // ("Total: N tests in M files"), which the staging spec-list guardrail reads.
    const files = new Set(tests.map((test) => test.location.file));
    this.listed = [
      ...tests.map((test) => `  ${test.titlePath().slice(1).join(" › ")}`),
      `Total: ${tests.length} test${tests.length === 1 ? "" : "s"} in ${files.size} file${files.size === 1 ? "" : "s"}`,
    ].join("\n");
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.ended += 1;
    const attempt = {
      errors: result.errors,
      project: projectOf(test),
      retry: result.retry,
      status: result.status,
      title: test.titlePath().slice(1).join(" > "),
    };
    if (attempt.status !== "passed" && attempt.status !== "skipped") {
      this.failures.push(attempt);
    }
    this.out.write(`${formatHead(attempt)}\n`);
    if (result.status === "skipped") {
      this.finals.set(test.id, "skipped");
    } else {
      this.finals.set(
        test.id,
        result.status === test.expectedStatus ? "passed" : "other"
      );
    }
  }

  onStdOut(chunk: string | Buffer, test?: TestCase): void {
    if (test && WITHHELD_PROJECTS.has(projectOf(test))) {
      return;
    }
    this.out.write(chunk);
  }

  onStdErr(chunk: string | Buffer, test?: TestCase): void {
    if (test && WITHHELD_PROJECTS.has(projectOf(test))) {
      return;
    }
    this.err.write(chunk);
  }

  onError(error: TestError): void {
    // An error tied to no test (setup, teardown, a worker crash) could still
    // carry page text when signed-in journeys are in the run.
    this.runError = true;
    this.err.write(`${formatError(error, this.withholdsAny)}\n`);
  }

  onEnd(result: FullResult): { status: FullResult["status"] } {
    // Nothing parked: the run's own verdict stands.
    const verdict =
      this.parked.size === 0
        ? { status: result.status, warned: [] }
        : this.judge(result.status);
    this.warned = verdict.warned;
    if (this.ended === 0 && this.listed) {
      this.out.write(`${this.listed}\n`);
    }
    const failed = this.failures;
    if (failed.length > 0) {
      this.out.write(`\n${failed.length} failed attempt(s):\n`);
      for (const attempt of failed) {
        this.out.write(`\n${formatResult(attempt)}\n`);
      }
    }
    if (this.ended > 0 || !this.listed) {
      this.writeCounts();
    }
    this.writeParked();
    // Check skips after parking so the printed verdict and the exit code agree.
    this.skipReport?.park(this.parked);
    const status =
      this.skipReport?.onEnd()?.status ??
      (verdict.status as FullResult["status"]);
    this.out.write(`\nrun ${status}\n`);
    return { status };
  }

  private judge(status: FullResult["status"]) {
    return judgeRun({
      status,
      runError: this.runError,
      failOnFlaky: this.failOnFlaky,
      parked: this.parked,
      tests: this.tests.map((test) => ({
        title: titleOf(test),
        spec: specOf(test),
        ran: test.results.length > 0,
        outcome: test.outcome(),
      })),
    });
  }

  /** Names each warning in the log, and every parked journey in the summary. */
  private writeParked(): void {
    for (const title of this.warned) {
      this.out.write(`\n${PARKED_WARNING}: ${title}`);
      this.out.write(`\n::warning::${PARKED_WARNING}: ${title}`);
    }
    const parked = this.tests.filter((test) => this.parked.has(specOf(test)));
    if (!(this.summaryFile && parked.length > 0)) {
      return;
    }
    const lines = parked.map((test) => {
      const title = titleOf(test);
      if (this.warned.includes(title)) {
        return `- ${PARKED_WARNING}: ${title}`;
      }
      const final = this.finals.get(test.id) ?? "did not run";
      return `- ${final}, parked product: ${title}`;
    });
    appendSummary(
      this.summaryFile,
      `### Parked-product journeys (report only)\n\n${lines.join("\n")}\n`
    );
  }

  /** Quarantined journeys never run, so they are listed and counted here. */
  private writeCounts(): void {
    for (const name of this.quarantined) {
      this.out.write(`\nskipped [quarantine] quarantine > ${name}`);
    }
    const warned = new Set(this.warned);
    const finals = this.tests
      .filter((test) => !warned.has(titleOf(test)))
      .map((test) => this.finals.get(test.id));
    const passed = finals.filter((final) => final === "passed").length;
    const skipped =
      finals.filter((final) => final === "skipped").length +
      this.quarantined.length;
    const total = this.planned + this.quarantined.length;
    const warnings = warned.size > 0 ? `, warned ${warned.size}` : "";
    this.out.write(
      `\njourney counts: passed ${passed}, skipped ${skipped}${warnings}, total ${total}\n`
    );
  }
}
