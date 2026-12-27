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

// The made-up people of apps/api/fastapi/scripts/seed_e2e_janitor_day.py and how
// they come in: office staff with a session at GMS Admin, cleaners in the phone
// app with the emailed code (helper, not a spec).

export type Office = "manager" | "supervisor" | "second";
export type Cleaner = "cleaner" | "outsider" | "spare";

export const API_ORIGIN = processEnv.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const OFFICE = "http://localhost:3101";
const PHONE = "http://localhost:3061";
const AUTH = "http://localhost:3100";
/** Placeholder of the seed, for a throwaway local database only. */
const PASSWORD = "e2e-day-pass-123";
const SHOTS = processEnv.E2E_SHOTS;

const mailbox = createMailbox(mailboxUrl(processEnv));
const CONTINUE = /^continue$/iu;
const CODE_SUBJECT = /is your Barrels code/iu;
const AGREE_URL = /\/agree(?:\?|$)/u;

export const emailOf = (who: Office | Cleaner) => `e2e.day.${who}@example.com`;

const SIZES = [390, 1280] as const;
const SCHEMES = ["light", "dark"] as const;

/** Pictures of a step at a phone and a desk width, light and dark, when E2E_SHOTS is set. */
export async function picture(page: Page, name: string): Promise<void> {
  if (!SHOTS) {
    return;
  }
  await mkdir(SHOTS, { recursive: true });
  const before = page.viewportSize();
  for (const colorScheme of SCHEMES) {
    await page.emulateMedia({ colorScheme });
    for (const width of SIZES) {
      await page.setViewportSize({ height: width === 390 ? 844 : 900, width });
      await page.screenshot({
        animations: "disabled",
        path: join(SHOTS, `${name}-${width}-${colorScheme}.png`),
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (before) {
    await page.setViewportSize(before);
  }
}

/** A signed-in page of GMS Admin. */
export async function office(browser: Browser, who: Office): Promise<Page> {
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

// The phone's camera: a picture the test puts in front of it, or a plain wall.
// The app's own scanner reads it.
function fakeCamera(): void {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 640;
  const draw = canvas.getContext("2d");
  const state: { label: HTMLImageElement | null } = { label: null };
  Object.assign(window, {
    showLabel: (source: string) => {
      const image = new Image();
      image.addEventListener("load", () => {
        state.label = image;
      });
      image.src = source;
    },
    hideLabel: () => {
      state.label = null;
    },
  });
  setInterval(() => {
    if (!draw) {
      return;
    }
    draw.fillStyle = "#888888";
    draw.fillRect(0, 0, 640, 640);
    if (state.label) {
      draw.drawImage(state.label, 120, 120, 400, 400);
    }
  }, 100);
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(canvas.captureStream(10));
}

/** The Janitor app on a phone 390 px wide, signed in with the emailed code. */
export async function phone(browser: Browser, who: Cleaner): Promise<Page> {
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
  await context.addInitScript(fakeCamera);
  const page = await context.newPage();
  await page.clock.install();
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
