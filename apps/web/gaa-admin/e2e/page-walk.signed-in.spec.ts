import { readdirSync } from "node:fs";
import { join, sep } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { ORIGIN, REGISTER_ACCOUNT_INDEX } from "./eregister-accounts";
import { API_URL, freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// A walk through every signed-in staff page with a fixed address, in a real
// browser on the built app. Read-only: the seeded first superuser opens each
// page and nothing is created or changed. A page fails on an uncaught error, on
// a file that does not arrive or that the content security policy refuses, and
// on the portal's own "could not be loaded" and "not found" screens.

interface StaffPage {
  /** Where the page sends the visitor, when it is only a forwarding address. */
  lands?: RegExp;
  path: string;
}

const PAGES: readonly StaffPage[] = [
  { path: "/" },
  { path: "/bus" },
  { path: "/bus/stops" },
  { path: "/bus/timetable" },
  { path: "/calendar" },
  { path: "/climate" },
  { path: "/coming-soon", lands: /^\/resources$/u },
  { path: "/docs" },
  { path: "/forecast-verification" },
  { path: "/hr" },
  { path: "/hr-setup" },
  { path: "/hr/absentee" },
  { path: "/hr/approvals" },
  { path: "/hr/clock" },
  { path: "/hr/documents" },
  { path: "/hr/forms" },
  { path: "/hr/leave" },
  { path: "/hr/parking" },
  { path: "/hr/payroll" },
  { path: "/hr/payroll/export-settings" },
  { path: "/hr/payroll/my-deductions" },
  { path: "/hr/payroll/my-payslips" },
  { path: "/hr/payroll/pay-rates" },
  { path: "/hr/payroll/tables" },
  { path: "/hr/reports" },
  { path: "/hr/shift" },
  { path: "/hr/status" },
  { path: "/hr/terminal" },
  { path: "/hr/timesheet" },
  { path: "/hr/training" },
  { path: "/it-tickets" },
  { path: "/janitor" },
  { path: "/janitor/areas" },
  { path: "/janitor/areas/labels" },
  { path: "/janitor/setup" },
  { path: "/janitor/shifts" },
  { path: "/janitor/staff" },
  { path: "/notifications" },
  { path: "/notifications/send" },
  { path: "/profile" },
  { path: "/quality-limits" },
  { path: "/quality-metrics" },
  { path: "/resources" },
  { path: "/roles" },
  { path: "/roster" },
  { path: "/salesbus", lands: /^\/salesbus\/sales$/u },
  { path: "/salesbus/inventory" },
  { path: "/salesbus/sales" },
  { path: "/salesbus/sales/cart" },
  { path: "/salesbus/settlements" },
  { path: "/salesbus/settlements/transactions" },
  { path: "/users" },
  { path: "/wxproducts" },
  { path: "/wxproducts/alerts" },
  { path: "/wxproducts/aviation" },
  { path: "/wxproducts/bulletins", lands: /^\/wxproducts\/alerts$/u },
  { path: "/wxproducts/bulletins/marine", lands: /^\/wxproducts\/alerts$/u },
  { path: "/wxproducts/climate" },
  { path: "/wxproducts/fcsts" },
  { path: "/wxproducts/hourly" },
  { path: "/wxproducts/hourly/deliveries" },
  { path: "/wxproducts/hourly/missing" },
  { path: "/wxproducts/hourly/month" },
  { path: "/wxproducts/nhc" },
  { path: "/wxproducts/taf" },
  { path: "/wxproducts/warnings" },
  { path: "/wxwatch", lands: /^\/wxwatch\/\d{4}\/\d{2}\/\d{2}$/u },
  { path: "/wxwatch/archive" },
];

const PAGE_FILE = "page.tsx";
const ROUTE_GROUP = /^\(.+\)$/u;
const OPTIONAL_REST = /^\[\[\.\.\..+\]\]$/u;
const FILE_KINDS = new Set(["font", "image", "script", "stylesheet"]);
const FAILURE_SCREEN = /could not be loaded|page not found/iu;
const CANCELLED = "net::ERR_ABORTED";

/** The fixed addresses of the page files under `folder`; `[id]` pages need a record. */
function staticPages(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(sep))
    .filter((parts) => parts.at(-1) === PAGE_FILE)
    .map((parts) =>
      parts
        .slice(0, -1)
        .filter((part) => !(ROUTE_GROUP.test(part) || OPTIONAL_REST.test(part)))
    )
    .filter((parts) => !parts.some((part) => part.startsWith("[")))
    .map((parts) => `/${parts.join("/")}`)
    .sort();
}

/** Everything that goes wrong on `page` from now on, one line for each fault. */
async function watch(page: Page): Promise<string[]> {
  const faults: string[] = [];
  page.on("pageerror", (error) =>
    faults.push(`page error: ${error.name}: ${error.message}`)
  );
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    // The browser drops a file it no longer needs when the page forwards.
    if (FILE_KINDS.has(request.resourceType()) && reason !== CANCELLED) {
      faults.push(`file failed: ${request.url()} (${reason})`);
    }
  });
  page.on("response", (response) => {
    const kind = response.request().resourceType();
    if (FILE_KINDS.has(kind) && response.status() >= 400) {
      faults.push(`file failed: ${response.url()} (${response.status()})`);
    }
  });
  // The policy is Report-Only in this app: a refused file still loads today and
  // stops loading on the day the policy is enforced.
  await page.exposeFunction("reportRefusedFile", (refused: string) => {
    faults.push(`file refused by the policy: ${refused}`);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (
        window as unknown as { reportRefusedFile: (text: string) => void }
      ).reportRefusedFile(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return faults;
}

test(
  "the walk lists every staff page with a fixed address",
  {
    tag: ["@journey-gaa-admin-page-walk", "@smoke"],
  },
  ({ baseURL }, testInfo) => {
    expect(baseURL).toBe(ORIGIN);
    const app = join(testInfo.project.testDir, "..", "src", "app", "(admin)");
    expect(PAGES.map(({ path }) => path).sort()).toEqual(staticPages(app));
  }
);

test.describe("every staff page opens", {
  tag: ["@journey-gaa-admin-page-walk", "@smoke"],
}, () => {
  // One session for the whole walk: a sign-in for each page would pass the API's
  // limit of ten a minute.
  let context: BrowserContext | null = null;
  test.beforeAll(async ({ browser }) => {
    if (await isJourneyStack(API_URL)) {
      context = await browser.newContext({
        storageState: await freshStorageState(
          REGISTER_ACCOUNT_INDEX,
          accountPool(processEnv)[0]
        ),
      });
    }
  });
  test.afterAll(async () => {
    await context?.close();
  });

  async function onPage(
    visit: (page: Page, faults: string[]) => Promise<void>
  ) {
    test.skip(!context, "Not the browser-journeys API (fails in CI, #4342).");
    if (!context) return;
    const page = await context.newPage();
    try {
      await visit(page, await watch(page));
    } finally {
      await page.close();
    }
  }

  async function open(page: Page, { path, lands }: StaffPage) {
    const response = await page.goto(path);
    expect.soft(response?.status(), "status of the page").toBe(200);
    await expect(page.getByRole("main")).toBeVisible();
    // The grey shapes shown while the server still answers.
    await expect(page.getByRole("status", { name: "Loading" })).toHaveCount(0);
    // Files that a part of the page asks for after the first ones.
    await page.waitForLoadState("networkidle");
    const { pathname } = new URL(page.url());
    if (lands) {
      expect.soft(pathname).toMatch(lands);
    } else {
      expect.soft(pathname).toBe(path);
    }
    await expect
      .soft(page.getByRole("heading", { name: FAILURE_SCREEN }))
      .toHaveCount(0);
  }

  for (const staffPage of PAGES) {
    test(`${staffPage.path} opens without a page error or a blocked file`, () =>
      onPage(async (page, faults) => {
        await open(page, staffPage);
        expect(faults).toEqual([]);
      }));
  }

  test("a page with planted faults does not pass", () =>
    onPage(async (page, faults) => {
      await open(page, { path: "/resources" });
      expect(faults).toEqual([]);
      await page.evaluate(() => {
        setTimeout(() => {
          throw new Error("planted");
        }, 0);
        const sheet = document.createElement("link");
        sheet.rel = "stylesheet";
        sheet.href = "/_next/static/planted.css";
        const picture = document.createElement("img");
        picture.src = "https://planted.example.test/picture.png";
        document.body.append(sheet, picture);
      });
      await expect
        .poll(() => [...new Set(faults)].sort())
        .toEqual([
          "file failed: http://localhost:3001/_next/static/planted.css (404)",
          "file failed: https://planted.example.test/picture.png (net::ERR_NAME_NOT_RESOLVED)",
          "file refused by the policy: img-src https://planted.example.test/picture.png",
          "page error: Error: planted",
        ]);
    }));
});
