import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

// Explicit checks for a phone-sized customer (375 px, docs/design/bookings.md).
// axe finds only part of WCAG; these cover the rest of the BK-29 list: target
// size, sideways scroll, and where focus lands after a step changes.
//
// Code passed to page.evaluate runs in the browser and cannot see functions
// defined out here, so everything the browser needs is defined inside the
// callback.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** Every WCAG 2.1 A/AA violation axe reports on the page, one line each. */
export async function wcagViolations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations.map(
    (violation) =>
      `${violation.id} (${violation.impact}): ${violation.help}, ${violation.nodes.length} element(s), e.g. ${violation.nodes[0]?.target.join(" ")}`
  );
}

/**
 * Fails unless the page fits the viewport width (no sideways scroll). On
 * failure the message names the elements that reach past the viewport edge,
 * so the element at fault is in the CI log.
 */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const state = await page.evaluate(() => {
    const edge = window.innerWidth;
    const past: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      const right = element.getBoundingClientRect().right;
      if (right > edge + 0.5 && past.length < 5) {
        const classes = element.getAttribute("class") ?? "";
        past.push(
          `${element.tagName.toLowerCase()}.${classes.replace(/\s+/gu, ".")} right=${Math.round(right)}`
        );
      }
    }
    return {
      past,
      scroll: document.scrollingElement?.scrollWidth ?? 0,
      viewport: edge,
    };
  });
  expect(
    state.scroll,
    `page scroll width (past the edge: ${state.past.join(" | ") || "none"})`
  ).toBeLessThanOrEqual(state.viewport);
}

/**
 * Visible controls smaller than 44 px in either direction, as short labels.
 * A native radio or checkbox is measured by its label (the visible chip), never
 * by the hidden input inside it. Screen-reader-only text is skipped, and so
 * are links inside running text, which WCAG 2.5.8 exempts.
 */
export function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const MIN_PX = 44;
    const selector = [
      "a[href]",
      "button",
      "summary",
      "select",
      "textarea",
      "input:not([type=hidden])",
      "[role=button]",
    ].join(",");

    // The element a finger meets: a native choice's label, else the control.
    // A native choice with no label has no visible target of its own: skip it.
    const targetOf = (control: HTMLElement): HTMLElement | null => {
      const isNativeChoice =
        control instanceof HTMLInputElement &&
        (control.type === "radio" || control.type === "checkbox");
      if (!isNativeChoice) {
        return control;
      }
      return control.closest("label");
    };

    // A native choice's label is measured by its visible part: the first child
    // that is not the (invisible, absolutely positioned) input. Other controls
    // are measured by their own box.
    const boxOf = (target: HTMLElement): DOMRect => {
      const visible =
        target.tagName === "LABEL"
          ? Array.from(target.children).find(
              (child) => !(child instanceof HTMLInputElement)
            )
          : undefined;
      return (visible ?? target).getBoundingClientRect();
    };

    const isInlineLinkInText = (control: HTMLElement): boolean =>
      control instanceof HTMLAnchorElement &&
      getComputedStyle(control).display === "inline" &&
      control.closest("p, li") !== null;

    const seen = new Set<HTMLElement>();
    const small: string[] = [];
    for (const control of document.querySelectorAll<HTMLElement>(selector)) {
      const target = targetOf(control);
      if (
        target === null ||
        control.closest(".book-sr-only") ||
        // The honeypot is off-screen and inert: people never reach it.
        control.closest("[data-honeypot]") ||
        isInlineLinkInText(control) ||
        seen.has(target)
      ) {
        continue;
      }
      seen.add(target);
      if (getComputedStyle(target).visibility === "hidden") {
        continue;
      }
      const box = boxOf(target);
      // Zero or 1 px: visually hidden (sr-only, or a skip link before focus).
      // A skip link is checked by its focused size in the spec instead.
      if (box.width <= 1 || box.height <= 1) {
        continue;
      }
      if (box.width < MIN_PX || box.height < MIN_PX) {
        const label = (
          target.getAttribute("aria-label") ??
          target.textContent ??
          ""
        )
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, 40);
        small.push(
          `${target.tagName.toLowerCase()} "${label}" ${Math.round(box.width)}x${Math.round(box.height)}`
        );
      }
    }
    return small;
  });
}

/** The text of the element that has keyboard focus, trimmed. */
export function focusedText(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
}

/**
 * Presses Tab until `target` has focus, failing after `limit` presses. Proves
 * the control is reachable by keyboard in ordinary tab order.
 */
export async function tabTo(
  page: Page,
  target: Locator,
  limit = 80
): Promise<void> {
  for (let press = 0; press < limit; press += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error(`focus never reached the target within ${limit} Tab presses`);
}
