import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from "@playwright/test/reporter";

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

export default class SafeListReporter implements Reporter {
  private withholdsAny = false;
  private readonly last = new Map<string, Attempt>();

  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  printsToStdio(): boolean {
    return true;
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    this.withholdsAny = suite
      .allTests()
      .some((test) => WITHHELD_PROJECTS.has(projectOf(test)));
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const attempt = {
      errors: result.errors,
      project: projectOf(test),
      retry: result.retry,
      status: result.status,
      title: test.titlePath().slice(1).join(" > "),
    };
    this.last.set(test.id, attempt);
    process.stdout.write(`${formatHead(attempt)}\n`);
  }

  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  onStdOut(chunk: string | Buffer, test?: TestCase): void {
    if (test && WITHHELD_PROJECTS.has(projectOf(test))) {
      return;
    }
    process.stdout.write(chunk);
  }

  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  onStdErr(chunk: string | Buffer, test?: TestCase): void {
    if (test && WITHHELD_PROJECTS.has(projectOf(test))) {
      return;
    }
    process.stderr.write(chunk);
  }

  onError(error: TestError): void {
    // An error tied to no test (setup, teardown, a worker crash) could still
    // carry page text when signed-in journeys are in the run.
    process.stderr.write(`${formatError(error, this.withholdsAny)}\n`);
  }

  onEnd(result: FullResult): void {
    const failed = [...this.last.values()].filter(
      (attempt) => attempt.status !== "passed" && attempt.status !== "skipped"
    );
    if (failed.length > 0) {
      process.stdout.write(`\n${failed.length} failed:\n`);
      for (const attempt of failed) {
        process.stdout.write(`\n${formatResult(attempt)}\n`);
      }
    }
    process.stdout.write(`\nrun ${result.status}\n`);
  }
}
