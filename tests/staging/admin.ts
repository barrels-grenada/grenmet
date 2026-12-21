import type { Page } from "@playwright/test";
import { expectUrl } from "./signed-in-safe";
import type { StagingAccount } from "./staging";
import { appUrl, expect, host, signInWithPassword, test } from "./staging";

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
  await expectUrl(page, AUTH_HOST_URL);
  await signInWithPassword(page, account);
  await expectUrl(page, ADMIN_HOST_URL, { timeout: 30_000 });
  const response = await page.goto(host(stagingDomain, "admin", path));
  expect(
    response?.status(),
    "the admin page answered with an error"
  ).toBeLessThan(400);
}

/**
 * Fails (STAGING_REQUIRE_ADMIN_ACCOUNT=1) or skips (everywhere else) when no admin
 * test account is set, the admin counterpart of the account rule (#3436, #4343).
 */
export function requireAdminTestAccount(
  adminAccount: StagingAccount | undefined,
  requireAdminAccount: boolean
): adminAccount is StagingAccount {
  if (!adminAccount && requireAdminAccount) {
    throw new Error(
      "STAGING_ADMIN_EMAIL and STAGING_ADMIN_PASSWORD are required in this run"
    );
  }
  test.skip(
    !adminAccount,
    "STAGING_ADMIN_EMAIL and STAGING_ADMIN_PASSWORD are not set (skipped locally; fails with STAGING_REQUIRE_ADMIN_ACCOUNT=1, #4343)"
  );
  return adminAccount !== undefined;
}

export const ADMIN_ERROR_BOUNDARY = /something went wrong/iu;
