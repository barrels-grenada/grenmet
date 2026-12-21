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

export async function fillSecret(
  target: Locator,
  value: string,
  _name: string
): Promise<void> {
  try {
    await target.waitFor({ state: "visible" });
    await target.evaluate(setFieldValue, value);
  } catch {
    throw new Error("could not fill a field; the value is not shown");
  }
}
