import type {
  FullResult,
  Reporter,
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
 * first line of each error only (the spec's own fixed `message`), every other
 * project prints the full message as `list` did. It prints no stack, code
 * frame, snapshot, attachment or test output for a signed-in test.
 */

/** The projects whose failure detail is withheld: those that sign in. */
export const WITHHELD_PROJECTS: ReadonlySet<string> = new Set(["signed-in"]);

const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "gu");
const FIRST_LINE_MAX = 160;

/** The text printed for one error: all of it, or only its first line when withheld. */
export function formatError(
  error: Pick<TestError, "message">,
  withheld: boolean
): string {
  const message = (error.message ?? "").replace(ANSI, "");
  if (!withheld) {
    return message;
  }
  const first = message.split("\n", 1)[0] ?? "";
  return `${first.slice(0, FIRST_LINE_MAX)}\n  (details withheld: this journey signs in)`;
}

/** One finished attempt as printed lines. */
export function formatResult(input: {
  errors: readonly Pick<TestError, "message">[];
  project: string;
  retry: number;
  status: string;
  title: string;
}): string {
  const withheld = WITHHELD_PROJECTS.has(input.project);
  const attempt = input.retry > 0 ? ` (retry #${input.retry})` : "";
  const head = `${input.status === "passed" ? "ok" : input.status} [${input.project}] ${input.title}${attempt}`;
  if (input.status === "passed" || input.status === "skipped") {
    return head;
  }
  const body = input.errors
    .map((error) => `  ${formatError(error, withheld).replace(/\n/gu, "\n  ")}`)
    .join("\n");
  return body ? `${head}\n${body}` : head;
}

function projectOf(test: TestCase): string {
  return test.parent.project()?.name ?? "";
}

export default class SafeListReporter implements Reporter {
  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  printsToStdio(): boolean {
    return true;
  }

  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  onTestEnd(test: TestCase, result: TestResult): void {
    process.stdout.write(
      `${formatResult({
        errors: result.errors,
        project: projectOf(test),
        retry: result.retry,
        status: result.status,
        title: test.titlePath().slice(1).join(" > "),
      })}\n`
    );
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

  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  onError(error: TestError): void {
    // A run-level error (setup, teardown) is not tied to one project.
    process.stderr.write(`${formatError(error, false)}\n`);
  }

  // biome-ignore lint/style/useThisInClassMethods: the Reporter interface
  onEnd(result: FullResult): void {
    process.stdout.write(`\nrun ${result.status}\n`);
  }
}
