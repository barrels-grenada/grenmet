import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  expectNoSidewaysScroll,
  focusedText,
  smallTargets,
  tabTo,
  wcagViolations,
} from "./phone-checks";
import { chooseService, openCategory } from "./service-choice";

// BK-29 (#1669): finish a booking on a phone or with a screen reader. Requires
// the same API with the Babydoll seed as booking.spec.ts
// (scripts/verification/e2e-api.sh prepare, then serve) and this app on :3015.
// Every check runs at 375 px, the design's phone reference width.

const SLUG = "babydoll-beauty-bar";
const BUSINESS = "Babydoll Beauty Bar";
const CATEGORY = "Brows";
const SERVICE = "Signature brow sculpt & wax";

test.use({ viewport: { width: 375, height: 812 } });

/** Opens the booking form on the storefront and waits for the service list. */
async function openStorefront(page: Page) {
  await page.goto(`/${SLUG}`, { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("heading", { level: 1, name: BUSINESS })
  ).toBeVisible();
  const form = page.getByRole("form", { name: "Book an appointment" });
  await openCategory(form, CATEGORY);
  return form;
}

/** Layout and axe checks shared by every page state the customer sees. */
async function expectPhoneReady(page: Page, state: string) {
  // The step's entrance slide runs for 220 ms after a change: measure the page at rest.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .querySelector('.book-pane[data-active="true"]')
            ?.getAnimations()
            .filter((animation) => animation.playState !== "finished").length ??
          0
      )
    )
    .toBe(0);
  await expectNoSidewaysScroll(page);
  expect(await smallTargets(page), `${state}: controls under 44 px`).toEqual(
    []
  );
  expect(await wcagViolations(page), `${state}: axe`).toEqual([]);
}

test("the storefront at 375 px: no sideways scroll, 44 px controls, no axe violations", async ({
  page,
}) => {
  const form = await openStorefront(page);
  await expect(form.getByRole("radio", { name: SERVICE })).toBeVisible();
  await expectPhoneReady(page, "storefront");
});

test("the skip link is a 44 px target once keyboard focus reaches it", async ({
  page,
}) => {
  // Hidden until focused (a 1 px sr-only box before that), so it is checked
  // here, where a keyboard user first meets it.
  await page.goto(`/${SLUG}`, { waitUntil: "domcontentloaded" });
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  const box = await skip.boundingBox();
  expect(box?.height ?? 0, "focused skip link height").toBeGreaterThanOrEqual(
    44
  );
});

test("each booking step moves focus to its heading and announces it", async ({
  page,
}) => {
  const form = await openStorefront(page);
  await chooseService(form, CATEGORY, SERVICE);
  const next = form.getByRole("button", { name: "Continue" });
  // Continue is disabled (aria-disabled) until a service is chosen; once it is
  // chosen the step moves on Continue, never on the radio itself.
  await next.click();

  const stepTwo = "Step 2 of 3: Time";
  await expect(form.getByRole("heading", { name: stepTwo })).toBeFocused();
  await expect(
    page.getByRole("status").filter({ hasText: stepTwo })
  ).toHaveCount(1);
  await expectPhoneReady(page, "step 2");

  const times = form.getByRole("group", { exact: true, name: "Time" });
  await expect(times.getByRole("radio").first()).toBeVisible();
  await times.getByRole("radio").first().check();
  await form.getByRole("button", { name: "Continue" }).click();

  const stepThree = "Step 3 of 3: Details";
  await expect(form.getByRole("heading", { name: stepThree })).toBeFocused();
  await expectPhoneReady(page, "step 3");
});

test("keyboard alone: choose a service, continue, go back", async ({
  page,
}) => {
  // Every move is a Tab (or Shift+Tab) press, so this proves each control is
  // reachable in ordinary tab order. The only code-driven focus is the step
  // heading after Continue or Back.
  const form = await openStorefront(page);
  const service = form.getByRole("radio", { name: SERVICE });
  await tabTo(page, service);
  await page.keyboard.press("Space");
  await expect(service).toBeChecked();

  const next = form.getByRole("button", { name: "Continue" });
  await tabTo(page, next);
  await page.keyboard.press("Enter");
  await expect(
    form.getByRole("heading", { name: "Step 2 of 3: Time" })
  ).toBeFocused();

  // Back comes before the heading in the form, so one Shift+Tab reaches it.
  const back = form.getByRole("button", { name: "Back", exact: true });
  await page.keyboard.press("Shift+Tab");
  await expect(back).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    form.getByRole("heading", { name: "Step 1 of 3: Service" })
  ).toBeFocused();
  await expect(service).toBeChecked();
});

test("a booking finishes with focus moved to the confirmation heading", async ({
  page,
}) => {
  // A new address each run, so a rerun never meets an earlier booking's contact.
  const email = `a11y-${Date.now()}@example.com`;
  const form = await openStorefront(page);
  await chooseService(form, CATEGORY, SERVICE);
  await form.getByRole("button", { name: "Continue" }).click();

  const times = form.getByRole("group", { exact: true, name: "Time" });
  await times.getByRole("radio").first().check();
  await form.getByRole("button", { name: "Continue" }).click();

  await form.getByLabel("Name", { exact: true }).fill("Access Check");
  await form.getByLabel("Email", { exact: true }).fill(email);
  await expectPhoneReady(page, "details");

  // Submitting with the email left blank shows the error summary, role=alert,
  // with focus on it.
  await form.getByLabel("Email", { exact: true }).fill("");
  await form.getByRole("button", { name: "Request my booking" }).click();
  const summary = page.getByRole("alert").filter({
    hasText: "Please fix the following",
  });
  await expect(summary).toBeVisible();
  await expect(summary).toBeFocused();
  await expectPhoneReady(page, "details with errors");

  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Request my booking" }).click();

  const done = page.getByRole("region", { name: "Thank you, Access" });
  await expect(done).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: "Thank you, Access" })
  ).toBeFocused();
  expect(await focusedText(page)).toBe("Thank you, Access");
  await expectPhoneReady(page, "confirmation");
});

test("the manage-booking page at 375 px: no sideways scroll, 44 px controls, no axe violations", async ({
  page,
}) => {
  // A fresh booking whose manage link is opened, as from the confirmation email.
  const email = `a11y-manage-${Date.now()}@example.com`;
  const form = await openStorefront(page);
  await chooseService(form, CATEGORY, SERVICE);
  await form.getByRole("button", { name: "Continue" }).click();
  await form
    .getByRole("group", { exact: true, name: "Time" })
    .getByRole("radio")
    .first()
    .check();
  await form.getByRole("button", { name: "Continue" }).click();
  await form.getByLabel("Name", { exact: true }).fill("Manage Check");
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Request my booking" }).click();

  const done = page.getByRole("region", { name: "Thank you, Manage" });
  await expect(done).toBeVisible();
  await done.getByRole("link", { name: "Manage my booking" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Your booking" })
  ).toBeVisible();
  await expectPhoneReady(page, "manage");
});
