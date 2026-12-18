import { expect, type Page } from "@playwright/test";
import {
  appUrl,
  host,
  type StagingAccount,
  signInWithPassword,
} from "./staging";

const AUTH_HOST_URL = appUrl("auth");
const ADMIN_HOST_URL = appUrl("admin");

/**
 * Signs the admin test account into the admin console and opens `path`
 * (#2902). A signed-out visit to the console goes to its own sign-in page,
 * which hands off to the Barrels sign-in in one hop (apps/web/admin/src/proxy.ts).
 * After the sign-in the page is opened again so the journey reads the console
 * page itself, not the redirect.
 */
export async function openAdminConsole(
  page: Page,
  account: StagingAccount,
  stagingDomain: string,
  path: string
): Promise<void> {
  await page.goto(host(stagingDomain, "admin", path));
  await expect(page).toHaveURL(AUTH_HOST_URL);
  await signInWithPassword(page, account);
  await expect(page).toHaveURL(ADMIN_HOST_URL, { timeout: 30_000 });
  const response = await page.goto(host(stagingDomain, "admin", path));
  expect(response?.status(), path).toBeLessThan(400);
}

export const ADMIN_ERROR_BOUNDARY = /something went wrong/iu;
