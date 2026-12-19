import { expect, test } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { blockingAxeViolations, isDarkScheme } from "../../../../tests/kit/axe";
import { ORIGIN, REGISTER_ACCOUNT_INDEX } from "./eregister-accounts";
import { freshStorageState } from "./fresh-session";
import { ACCOUNTS, APPROVER_INDEX, REQUESTER_INDEX } from "./hr-accounts";
import { isJourneyStack } from "./journey-stack";

// Automated WCAG 2.1 A/AA checks (axe-core) on signed-in GMS portal pages, in
// both colour schemes (#3190). Read-only: each page is only opened. The HR pages
// use the seeded employee (hr-accounts.ts) and the portal pages the seeded first
// superuser (the eRegister journey's account); both are signed in by the setup
// project and exist only in the browser-journeys database.
// Serious and critical findings fail, as in apps/web/gms/e2e/a11y.spec.ts.

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const THEME_COOKIE = "theme_mode";

const SUPERUSER = "superuser";
const EMPLOYEE = "employee";
const APPROVER = "approver";

const PAGES = [
  { name: "dashboard", path: "/", who: SUPERUSER },
  { name: "users", path: "/users", who: SUPERUSER },
  { name: "roles", path: "/roles", who: SUPERUSER },
  { name: "weather products", path: "/wxproducts", who: SUPERUSER },
  { name: "hourly WIS2 register", path: "/wxproducts/hourly", who: SUPERUSER },
  { name: "quality limits", path: "/quality-limits", who: SUPERUSER },
  { name: "HR home", path: "/hr", who: EMPLOYEE },
  { name: "HR leave", path: "/hr/leave", who: EMPLOYEE },
  { name: "HR timesheet", path: "/hr/timesheet", who: EMPLOYEE },
  { name: "HR parking", path: "/hr/parking", who: EMPLOYEE },
  { name: "HR documents", path: "/hr/documents", who: EMPLOYEE },
  { name: "HR approvals", path: "/hr/approvals", who: APPROVER },
];

function storageFor(who: string): Promise<string> {
  if (who === SUPERUSER) {
    return freshStorageState(
      REGISTER_ACCOUNT_INDEX,
      accountPool(processEnv)[0]
    );
  }
  const index = who === APPROVER ? APPROVER_INDEX : REQUESTER_INDEX;
  return freshStorageState(index, ACCOUNTS[index]);
}

test.describe("GMS portal signed-in accessibility", {
  tag: "@journey-gaa-admin-a11y",
}, () => {
  for (const colorScheme of ["light", "dark"] as const) {
    for (const { name, path, who } of PAGES) {
      test(`${name} (${colorScheme}) has no serious or critical axe violations`, async ({
        browser,
      }, testInfo) => {
        test.skip(
          !(await isJourneyStack(API_URL)),
          "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; #4342, review by 2027-01-31)."
        );
        const context = await browser.newContext({
          colorScheme,
          storageState: await storageFor(who),
        });
        try {
          if (colorScheme === "dark") {
            await context.addCookies([
              { name: THEME_COOKIE, value: "dark", url: ORIGIN },
            ]);
          }
          const page = await context.newPage();
          await page.goto(path, { waitUntil: "domcontentloaded" });
          await expect(page.getByRole("heading").first()).toBeVisible();
          await expect(page).toHaveURL(
            new RegExp(`${path === "/" ? "/$" : path}$`, "u")
          );
          expect(await isDarkScheme(page)).toBe(colorScheme === "dark");
          expect(await blockingAxeViolations(page, testInfo)).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});
