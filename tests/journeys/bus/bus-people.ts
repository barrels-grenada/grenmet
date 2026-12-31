import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "@playwright/test";
import {
  createMailbox,
  declinedConsent,
  expect,
  mailboxUrl,
  processEnv,
  sessionStorageState,
  signInViaApi,
} from "../../kit";
import { requireJourneyStack } from "../../kit/journey-guard";

// The made-up people of apps/api/fastapi/scripts/seed_e2e_bus.py and how they come
// in: office staff with a session at GMS Admin, the others in the phone app with
// the emailed code (helper, not a spec).

export type Who = "officer" | "duty" | "viewer" | "driver" | "rider" | "nobody";

export const API_ORIGIN = processEnv.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
export const OFFICE = `http://localhost:${processEnv.E2E_OFFICE_PORT ?? "3001"}`;
const PHONE = "http://localhost:3062";
const AUTH = `http://localhost:${processEnv.E2E_AUTH_PORT ?? "3000"}`;
/** Placeholder of the seed, for a throwaway local database only. */
const PASSWORD = "e2e-bus-pass-123";
const SHOTS = processEnv.E2E_SHOTS;

const mailbox = createMailbox(mailboxUrl(processEnv));
const CONTINUE = /^continue$/iu;
const CODE_SUBJECT = /is your Barrels code/iu;
const AGREE_URL = /\/agree(?:\?|$)/u;

const emailOf = (who: Who) => `e2e.bus.${who}@example.com`;

/** A picture of a step, when E2E_SHOTS names a folder. */
export async function picture(page: Page, name: string): Promise<void> {
  if (SHOTS) {
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  }
}

/** A signed-in page of GMS Admin. */
export async function office(browser: Browser, who: Who): Promise<Page> {
  const session = await signInViaApi(`${API_ORIGIN}/api/v1`, {
    email: emailOf(who),
    password: PASSWORD,
  });
  const context = await browser.newContext({
    baseURL: OFFICE,
    viewport: { height: 900, width: 1280 },
    storageState: sessionStorageState({
      cookieName: "admin_session",
      expiresAt: session.expiresAt,
      origin: OFFICE,
      origins: [declinedConsent(OFFICE)],
      sessionToken: session.sessionToken,
    }),
  });
  return context.newPage();
}

/** The Bus app on a phone 390 px wide, signed in with the emailed code. */
export async function phone(browser: Browser, who: Who): Promise<Page> {
  // The auth page asks for the code itself, so the guard runs first, and again
  // directly before each send.
  await requireJourneyStack(API_ORIGIN);
  const context = await browser.newContext({
    baseURL: PHONE,
    hasTouch: true,
    isMobile: true,
    storageState: { cookies: [], origins: [declinedConsent(AUTH)] },
    viewport: { height: 844, width: 390 },
  });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with Barrels" }).click();
  await page.waitForURL(`${AUTH}/**`);
  const since = Date.now() - 1000;
  await page.getByLabel("Email address").fill(emailOf(who));
  await requireJourneyStack(API_ORIGIN);
  await page.getByRole("button", { name: CONTINUE }).click();
  await expect(page.getByLabel("Email code")).toBeVisible();
  const code = await mailbox.waitForCode({
    since,
    subject: CODE_SUBJECT,
    to: emailOf(who),
  });
  await requireJourneyStack(API_ORIGIN);
  await page.getByLabel("Email code").fill(code);
  // A seeded account has not agreed to the current Terms yet.
  await page.waitForURL(
    (url) => url.origin === PHONE || AGREE_URL.test(url.href)
  );
  if (AGREE_URL.test(page.url())) {
    await page.getByRole("button", { exact: true, name: "Agree" }).click();
  }
  await page.waitForURL(`${PHONE}/`);
  return page;
}
