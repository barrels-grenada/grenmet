import type { Page } from "@playwright/test";
import { expectUrl } from "./signed-in-safe";
import type { StagingAccount } from "./staging";
import {
  appUrl,
  expect,
  host,
  isOnApp,
  signInWithPassword,
  test,
} from "./staging";

/**
 * Shared steps for the phone-app journeys (#2697): Shop Keeper and Salesbus
 * are static Cloudflare Pages apps that sign in through auth.<staging domain>
 * (ADR-0086): one "Sign in with Barrels" button, then the password at auth,
 * then back to the app's own address.
 */

const SIGN_IN_BUTTON = /^sign in with barrels$/iu;
const AUTH_HOST_URL = appUrl("auth");
const CHOOSE_BUSINESS = /^choose a business$/iu;

/**
 * Fails (release gate) or skips (everywhere else) when no test account is
 * set, the same rule as the other signed-in journeys (#3436).
 */
export function requireTestAccount(
  account: StagingAccount | undefined,
  requireAccount: boolean
): account is StagingAccount {
  if (!account && requireAccount) {
    throw new Error(
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
    );
  }
  test.skip(
    !account,
    "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)"
  );
  return account !== undefined;
}

/** Opens the app, signs in through auth by password, and waits for the return to the app. */
export async function signInToPwa(
  page: Page,
  account: StagingAccount,
  stagingDomain: string,
  app: "shopkeeper" | "salesbus"
): Promise<void> {
  await page.goto(host(stagingDomain, app));
  await page.getByRole("button", { name: SIGN_IN_BUTTON }).click();
  await expectUrl(page, AUTH_HOST_URL);
  await signInWithPassword(page, account);
  await page.waitForURL((url) => isOnApp(url, app, stagingDomain), {
    timeout: 30_000,
  });
}

/**
 * After sign-in the app shows the business picker, or opens the business
 * straight away when the person has one. Picks the first business when asked.
 * `ready` is the control that proves the business screen is open.
 */
export async function openFirstBusiness(
  page: Page,
  ready: ReturnType<Page["locator"]>,
  noBusiness: RegExp
): Promise<void> {
  const picker = page.getByRole("heading", { name: CHOOSE_BUSINESS });
  const none = page.getByText(noBusiness);
  await expect(picker.or(ready).or(none).first()).toBeVisible({
    timeout: 30_000,
  });
  // An owner step, not a code fault: the test account needs a business.
  await expect(
    none,
    "the test account has no business for this app"
  ).toHaveCount(0);
  if (await picker.isVisible()) {
    await page.getByRole("list").getByRole("button").first().click();
  }
  await expect(ready).toBeVisible();
}
