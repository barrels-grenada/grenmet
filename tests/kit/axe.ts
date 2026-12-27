import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";
import { errors, expect } from "@playwright/test";

// Automated WCAG 2.1 A/AA checks (axe-core) for the signed-in journeys (#3190),
// the same rule as apps/web/gms/e2e/a11y.spec.ts and tests/staging/a11y.spec.ts
// (#3189): serious and critical findings fail, moderate and minor ones are kept
// as test annotations. Automation finds about a third of WCAG issues; it does not
// replace a keyboard and screen-reader pass. Not exported from index.ts, so the
// node guardrail tests that load the kit never import axe.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);

interface Violation {
  help: string;
  id: string;
  impact?: string | null;
  nodes: { target: unknown[] }[];
}

/** Fades here take well under a second; longer than this is not a fade. */
const REST_LIMIT_MS = 5000;

/** How long a page may show placeholders before the check fails. */
const CONTENT_LIMIT_MS = 15_000;

const describeViolation = (violation: Violation) =>
  `${violation.id} (${violation.impact}): ${violation.help}, ${violation.nodes.length} element(s), e.g. ${violation.nodes[0]?.target.join(" ")}`;

/** Runs a wait that may use up its time without failing the check. */
async function atMost(wait: Promise<unknown>): Promise<void> {
  try {
    await wait;
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) {
      throw error;
    }
  }
}

/**
 * Waits for data that arrives after the page. Before it, axe would measure grey
 * placeholders and pass a page whose real content fails. A page that never gets
 * past its placeholders fails here.
 */
async function hasContent(page: Page): Promise<void> {
  await atMost(
    page.waitForLoadState("networkidle", { timeout: REST_LIMIT_MS })
  );
  await expect(
    page.locator('[data-slot="skeleton"]:visible'),
    "the page still shows placeholders"
  ).toHaveCount(0, { timeout: CONTENT_LIMIT_MS });
}

/**
 * Waits until no colour or fade is still changing. A button that has just become
 * usable passes through half-transparent colours for a moment, and axe would
 * measure those. An animation without an end (a spinner) is not waited for, and
 * one that never gets to its end only delays the check, it does not stop it.
 */
async function atRest(page: Page): Promise<void> {
  await atMost(
    page.waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (animation) =>
              animation.playState !== "running" ||
              animation.effect?.getComputedTiming().endTime ===
                Number.POSITIVE_INFINITY
          ),
      undefined,
      { timeout: REST_LIMIT_MS }
    )
  );
}

/**
 * Runs axe on the page once its data is in and it is at rest. Returns the serious
 * and critical findings (empty means pass). Lesser findings go on `testInfo` as `axe-minor`.
 */
export async function blockingAxeViolations(
  page: Page,
  testInfo: TestInfo
): Promise<string[]> {
  await hasContent(page);
  await atRest(page);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  for (const violation of results.violations) {
    if (!BLOCKING_IMPACTS.has(violation.impact ?? "")) {
      testInfo.annotations.push({
        type: "axe-minor",
        description: describeViolation(violation),
      });
    }
  }
  return results.violations
    .filter((violation) => BLOCKING_IMPACTS.has(violation.impact ?? ""))
    .map(describeViolation);
}

/** True when the page is in the dark scheme (the `dark` class on <html>). */
export function isDarkScheme(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    document.documentElement.classList.contains("dark")
  );
}
