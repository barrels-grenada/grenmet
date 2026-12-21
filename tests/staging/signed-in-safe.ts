import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Assertions for signed-in journeys whose failure output holds no page
 * content (#3535, the #4537 security review). A failed Playwright matcher
 * prints what it compared: `toHaveURL` the address, `toEqual` the arrays, the
 * text matchers the page text. Signed-in pages show real staff names and
 * emails, and the log of a public repository is read by anyone. Each helper
 * here compares to a boolean or a number, so the message is a fixed sentence.
 * artifact-guard.test.mjs fails a signed-in spec that uses anything else.
 */

/** Retries until the page address matches; a failure says so and prints no address. */
export async function expectUrl(
  page: Page,
  pattern: RegExp,
  options: { timeout?: number } = {}
): Promise<void> {
  await expect
    .poll(() => pattern.test(page.url()), {
      message: "the page is not at the address the journey expects",
      timeout: options.timeout ?? 15_000,
    })
    .toBe(true);
}

/** Fails when the page raised an uncaught error; the error text is not printed. */
export function expectNoPageErrors(errors: readonly string[]): void {
  expect(errors.length, "the page raised an uncaught error").toBe(0);
}

/** Fails when the list is not empty; only the message is printed, never the items. */
export function expectNone(items: readonly unknown[], message: string): void {
  // guard-allow-redacted: expectNone callers pass a literal (checked by the guard).
  expect(items.length, message).toBe(0);
}
