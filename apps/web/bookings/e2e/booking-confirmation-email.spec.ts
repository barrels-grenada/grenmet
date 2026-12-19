import type { Page } from "@playwright/test";
import { test as base, expect } from "@playwright/test";
import { processEnv } from "../../../../tests/kit/env";
import { createMailbox, mailboxUrl } from "../../../../tests/kit/mailbox";
import { chooseService } from "./service-choice";

// The booking journey that crosses the worker and the email (ADR-0081, #3069):
// a guest books on the page, the API queues the confirmation email, the worker
// sends it, and the mail catcher receives it. The test reads the email there,
// checks what it says, and opens the manage link from the email (not the one on
// the page) to see the same booking.
//
// Data and stack: as book-manage-cancel.spec.ts, plus the mail catcher and the
// API's worker (scripts/verification/e2e-api.sh runs both). The seeded services
// take no deposit, so the email is "We received your booking request".
//
// The booking is cancelled at the end so the seed's free times are not used up;
// that cancellation email is not asserted here.

const SLUG = "babydoll-beauty-bar";
const BUSINESS = "Babydoll Beauty Bar";
const CATEGORY = "Brows";
const SERVICE = "Signature brow sculpt & wax";
const RE_MANAGE_PATH = new RegExp(`^/${SLUG}/booking/[\\w-]+$`, "u");
const RE_MANAGE_PATH_END = new RegExp(`/${SLUG}/booking/[\\w-]+$`, "u");
// Where the emailed link may point: the app under test, or the production host
// the seed falls back to when the app address is not https (seed.py).
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const PRODUCTION_HOST = "bookings.barrels.gd";
const RE_MANAGE_URL_IN_TEXT = new RegExp(
  `https?://[^\\s<>"]+/${SLUG}/booking/[\\w-]+`,
  "u"
);
const RECEIVED_SUBJECT = new RegExp(
  `^We received your booking request at ${BUSINESS}$`,
  "u"
);
// The worker drains the outbox at seconds 10 and 40, so the email can take 30 s.
const MAIL_TIMEOUT_MS = 70_000;

/** The path of the emailed manage link, after checking where it points. The test
 * opens only the path, on the app under test: it never visits the link's own host. */
function manageLinkPath(link: string): string {
  const url = new URL(link);
  const known =
    LOCAL_HOSTS.has(url.hostname) || url.hostname === PRODUCTION_HOST;
  expect(
    known,
    `the manage link points at ${url.hostname}, which is neither the local app nor ${PRODUCTION_HOST}`
  ).toBe(true);
  expect(url.pathname).toMatch(RE_MANAGE_PATH);
  return url.pathname;
}

/** Opens the manage page and cancels the booking if it is still open. */
async function cancelBooking(page: Page, path: string): Promise<void> {
  await page.goto(path);
  const booking = page.getByRole("article");
  const cancel = booking.getByRole("button", { name: "Cancel booking" });
  const confirm = booking.getByRole("group", { name: "Confirm cancellation" });
  await expect(
    cancel.or(booking.getByText("Cancelled", { exact: true }))
  ).toBeVisible();
  if ((await cancel.count()) === 0) {
    return;
  }
  // The button is controlled by React: retry until the page has hydrated.
  await expect(async () => {
    await cancel.click();
    await expect(confirm).toBeVisible({ timeout: 2000 });
  }).toPass();
  await confirm.getByRole("button", { name: "Yes, cancel my booking" }).click();
  await expect(booking.getByText("Cancelled", { exact: true })).toBeVisible();
}

const test = base.extend<object, { mailbox: ReturnType<typeof createMailbox> }>(
  {
    mailbox: [
      async ({ playwright: _playwright }, use) => {
        await use(createMailbox(mailboxUrl(processEnv)));
      },
      { scope: "worker" },
    ],
  }
);

test("a guest books and the confirmation email carries a working manage link", {
  tag: ["@journey-booking-email", "@smoke"],
}, async ({ page, mailbox }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // A hyphen, not "+tag": see book-manage-cancel.spec.ts (#1982).
  const email = `e2e-mail-${Date.now()}@example.com`;
  const first = "Mailed";
  const startedAt = Date.now();
  let cleanupPath: string | null = null;

  try {
    await page.goto(`/${SLUG}`);
    await expect(
      page.getByRole("heading", { level: 1, name: BUSINESS })
    ).toBeVisible();
    const form = page.getByRole("form", { name: "Book an appointment" });
    const times = form.getByRole("group", { exact: true, name: "Time" });

    // The radio is controlled by React: retry until the page has hydrated.
    await expect(async () => {
      if (!(await times.isVisible())) {
        await chooseService(form, CATEGORY, SERVICE);
      }
      await expect(times).toBeVisible({ timeout: 5000 });
    }).toPass();

    // The last day offered: the studio refuses cancelling inside 24 hours.
    const days = form.getByRole("group", { exact: true, name: "Day" });
    await days.getByRole("radio").last().check();
    await times.getByRole("radio").first().check();

    await form.getByLabel("Name", { exact: true }).fill(`${first} Tester`);
    await form.getByLabel("Email", { exact: true }).fill(email);
    await form.getByRole("button", { name: "Request my booking" }).click();

    const done = page.getByRole("region", { name: `Thank you, ${first}` });
    await expect(done).toBeVisible();
    await expect(done.getByText(SERVICE)).toBeVisible();
    // The page's own link, a path on this app: used to cancel even if a check
    // below fails.
    cleanupPath = await done
      .getByRole("link", { name: "Manage my booking" })
      .getAttribute("href");

    // The output: the email the worker sent, read from the mail catcher.
    const mail = await mailbox.waitForMail({
      to: email,
      since: startedAt - 5000,
      subject: RECEIVED_SUBJECT,
      timeoutMs: MAIL_TIMEOUT_MS,
    });
    const body = await mailbox.text(mail.id);
    expect(body).toContain(SERVICE);
    const manageUrl = RE_MANAGE_URL_IN_TEXT.exec(body)?.[0];
    expect(manageUrl, "the email holds the manage link").toBeDefined();

    // The link from the email opens the booking the guest just made.
    // Only the path is opened, on the app under test (see manageLinkPath).
    await page.goto(manageLinkPath(manageUrl ?? ""));
    await expect(page).toHaveURL(RE_MANAGE_PATH_END);
    await expect(
      page.getByRole("heading", { level: 1, name: "Your booking" })
    ).toBeVisible();
    const booking = page.getByRole("article");
    await expect(booking.getByRole("heading", { name: SERVICE })).toBeVisible();
    await expect(booking.getByText(`${first} Tester`)).toBeVisible();
  } finally {
    // Cancel, so the seeded time is free for the next run, also after a failure.
    if (cleanupPath) {
      // Path only: never open another host.
      await cancelBooking(
        page,
        new URL(cleanupPath, "http://localhost").pathname
      );
    }
  }

  expect(pageErrors).toEqual([]);
});
