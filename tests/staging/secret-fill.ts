import type { Locator } from "@playwright/test";

/**
 * Fills a field that carries a credential or a one-time code (#2902 review).
 *
 * Playwright's `fill(value)` records a step titled `Fill "<value>"`, which the
 * HTML report of a failed run would show and the journeys job uploads. So the
 * value is set in the page instead: the native value setter, then `input` and
 * `change` events, which React-controlled inputs pick up. The value is an
 * argument, not part of a step title.
 *
 * A failed fill rethrows a message that names the field and never the value.
 * Type-only import from Playwright, so the guardrail test can use a fake.
 */

/** Runs in the page: must not refer to anything outside its own body. */
function setFieldValue(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * Throws the failure for a field. One literal message per known field: the
 * label is kept, a value never is, and artifact-guard.test.mjs requires every
 * thrown text to be a string literal.
 */
function failFill(name: string): never {
  switch (name) {
    case "the email field":
      throw new Error("could not fill the email field; the value is not shown");
    case "the password field":
      throw new Error(
        "could not fill the password field; the value is not shown"
      );
    case "the authenticator code field":
      throw new Error(
        "could not fill the authenticator code field; the value is not shown"
      );
    default:
      throw new Error("could not fill a field; the value is not shown");
  }
}

export async function fillSecret(
  target: Locator,
  value: string,
  name: string
): Promise<void> {
  try {
    await target.waitFor({ state: "visible" });
    await target.evaluate(setFieldValue, value);
  } catch {
    failFill(name);
  }
}
