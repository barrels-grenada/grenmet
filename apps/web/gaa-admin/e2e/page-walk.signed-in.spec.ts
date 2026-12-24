import { readdirSync } from "node:fs";
import { join, sep } from "node:path";
import type { BrowserContext, Page, Request } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { ORIGIN, REGISTER_ACCOUNT_INDEX } from "./eregister-accounts";
import { API_URL, freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// A walk through every signed-in staff page with a fixed address, in a real
// browser on the built app. Read-only: the seeded first superuser opens each
// page and nothing is created or changed. A page fails on an uncaught error, on
// a file that does not arrive or that the content security policy refuses, and
// a screen or an alert that says something could not be loaded.

interface StaffPage {
  /**
   * A fault this page is known to have, and why. It must be there and be the only
   * one: the page fails here on the day it is repaired, until this goes.
   */
  known?: { fault: RegExp; why: string };
  /**
   * The database this page reads, when the journeys stack does not have it
   * (scripts/verification/e2e-api.sh). The page must then say that it could not
   * load; the day the stack has the database the page fails here until this goes.
   */
  lacks?: string;
  /** Where the page sends the visitor, when it is only a forwarding address. */
  lands?: RegExp;
  path: string;
}

// The journeys stack has no file storage, so no staff photo can be sent.
const NO_PHOTOS = {
  fault: /^file failed: \S+\/api\/v1\/profile-images\/org\/\S+ \(503\)$/u,
  why: "no file storage here",
};

const RESOURCES = /^\/resources$/u;

const PAGES: readonly StaffPage[] = [
  { path: "/" },
  { path: "/bus", lacks: "transport" },
  { path: "/bus/stops", lacks: "transport" },
  { path: "/bus/timetable", lacks: "transport" },
  { path: "/calendar" },
  { path: "/climate" },
  { path: "/coming-soon", lands: RESOURCES },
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
  { path: "/janitor/problems" },
  { path: "/janitor/programme" },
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
  {
    path: "/salesbus",
    lands: /^\/salesbus\/sales$/u,
    lacks: "stores",
  },
  { path: "/salesbus/inventory", lacks: "stores" },
  { path: "/salesbus/sales", lacks: "stores" },
  { path: "/salesbus/sales/cart" },
  { path: "/salesbus/settlements", lacks: "stores" },
  { path: "/salesbus/settlements/transactions", lacks: "stores" },
  { path: "/users", known: NO_PHOTOS },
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
  { path: "/wxproducts/nhc", lacks: "wxwatch" },
  { path: "/wxproducts/taf" },
  { path: "/wxproducts/warnings" },
  {
    path: "/wxwatch",
    lands: /^\/wxwatch\/\d{4}\/\d{2}\/\d{2}$/u,
    lacks: "wxwatch",
  },
  { path: "/wxwatch/archive", lacks: "wxwatch" },
];

const PAGE_FILE = "page.tsx";
// The sign-in page is here: the only pages of this app outside the staff gate.
const OPEN_PAGES = "(full-width-pages)";
const ROUTE_GROUP = /^\(.+\)$/u;
const OPTIONAL_REST = /^\[\[\.\.\..+\]\]$/u;
const FILE_KINDS = new Set(["font", "image", "script", "stylesheet"]);
const FAILURE_WORDS =
  /could not (?:be )?(?:load|read)|unable to (?:load|read)|cannot (?:see|view)|do not have (?:access|permission)|unavailable|page not found|something went wrong/iu;
const LOADING_WORDS = /^loading/iu;
const REGISTER_READS = /\/api\/v1\/eregister\//u;
// The production build sends the content security policy; `next dev` does not.
const PRODUCTION = processEnv.E2E_WEB_SERVER === "start";
const CANCELLED = "net::ERR_ABORTED";
const DROPPABLE = new Set(["font", "image"]);

/** The fixed addresses of the staff pages in `app`; `[id]` pages need a record. */
function staticPages(app: string): string[] {
  return readdirSync(app, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(sep))
    .filter((parts) => parts.at(-1) === PAGE_FILE && parts[0] !== OPEN_PAGES)
    .map((parts) =>
      parts
        .slice(0, -1)
        .filter((part) => !(ROUTE_GROUP.test(part) || OPTIONAL_REST.test(part)))
    )
    .filter((parts) => !parts.some((part) => part.startsWith("[")))
    .map((parts) => `/${parts.join("/")}`)
    .sort();
}

interface Watch {
  /** What went wrong so far, one line for each fault. */
  faults: string[];
  /** The requests without an answer yet, or that the page was busy just now. */
  waitingFor: () => string[];
}

// Quiet for this long means that a page has asked for everything. After a failed
// read it is longer: the page asks once more after a second, then shows its notice.
const QUIET_MS = 500;
const QUIET_AFTER_A_FAILED_READ_MS = 2000;

/**
 * `forwards`: the page only sends the visitor on. Under a loading screen Next.js
 * answers 200 and forwards from the browser, which opens the next address as a new
 * document and drops whatever the first one was still fetching.
 */
async function watch(page: Page, forwards: boolean): Promise<Watch> {
  const faults: string[] = [];
  const open = new Set<Request>();
  const leftBehind = new Set<Request>();
  let arrived = false;
  let leaving = false;
  let lastMove = Date.now();
  let quiet = QUIET_MS;
  const opensPage = (request: Request) =>
    request.isNavigationRequest() && request.frame() === page.mainFrame();
  page.on("pageerror", (error) =>
    faults.push(`page error: ${error.name}: ${error.message}`)
  );
  page.on("request", (request) => {
    // The first document can still ask for files until the next one arrives.
    if (leaving) leftBehind.add(request);
    if (forwards && arrived && opensPage(request)) {
      leaving = true;
      for (const old of open) leftBehind.add(old);
    }
    open.add(request);
    lastMove = Date.now();
  });
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    arrived = true;
    leaving = false;
  });
  page.on("requestfinished", (request) => {
    open.delete(request);
    lastMove = Date.now();
  });
  page.on("requestfailed", (request) => {
    open.delete(request);
    lastMove = Date.now();
    const reason = request.failure()?.errorText ?? "";
    // The browser drops a picture or font it no longer needs. A missing style sheet
    // is also reported as dropped, without an answer: the 404 is plain text and
    // `nosniff` refuses it.
    const dropped =
      reason === CANCELLED &&
      (DROPPABLE.has(request.resourceType()) || leftBehind.has(request));
    if (FILE_KINDS.has(request.resourceType()) && !dropped) {
      faults.push(`file failed: ${request.url()} (${reason})`);
    }
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    if (FILE_KINDS.has(response.request().resourceType())) {
      faults.push(`file failed: ${response.url()} (${response.status()})`);
    } else {
      // The page may never read the text of a refusal, and the browser then keeps
      // the request open for good (a prefetched link that answers 404).
      open.delete(response.request());
      quiet = QUIET_AFTER_A_FAILED_READ_MS;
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
  return {
    faults,
    waitingFor: () => {
      if (open.size > 0) {
        return [...open].map(
          (request) => `${request.method()} ${request.url()}`
        );
      }
      return Date.now() - lastMove < quiet
        ? ["the page was busy just now"]
        : [];
    },
  };
}

/** Each heading or alert on the page that says something did not load. */
async function failureNotices(page: Page): Promise<string[]> {
  const texts = [
    ...(await page.getByRole("heading").allInnerTexts()),
    ...(await page.getByRole("alert").allInnerTexts()),
  ];
  return texts
    .filter((text) => FAILURE_WORDS.test(text))
    .map((text) => `the page says: ${text.replace(/\s+/gu, " ").trim()}`);
}

test(
  "the walk lists every staff page with a fixed address",
  {
    tag: ["@journey-gaa-admin-page-walk", "@smoke"],
  },
  ({ baseURL }, testInfo) => {
    expect(baseURL).toBe(ORIGIN);
    const app = join(testInfo.project.testDir, "..", "src", "app");
    expect(PAGES.map(({ path }) => path).sort()).toEqual(staticPages(app));
  }
);

test.describe("every staff page opens", {
  tag: ["@journey-gaa-admin-page-walk", "@smoke"],
}, () => {
  // A fault here is a fault of the page, so a second try only costs time: a retry
  // that passes fails the run anyway (failOnFlakyTests).
  test.describe.configure({ retries: 0 });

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

  /** Opens the page, waits until it has asked for everything, and lists its faults. */
  async function open(page: Page, { path, lands }: StaffPage) {
    const { faults, waitingFor } = await watch(page, lands !== undefined);
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    const status = response?.status();
    // Soft: one visit reports everything that is wrong with the page.
    const note = expect.configure({ soft: true });
    note(status, "status of the page").toBe(200);
    await note(page.getByRole("main")).toBeVisible();
    await note.poll(waitingFor, "requests without an answer").toEqual([]);
    // The grey shapes and the "Loading" lines shown while the server answers.
    await note(
      page.getByRole("status").filter({ hasText: LOADING_WORDS })
    ).toHaveCount(0);
    await note(page.getByRole("status", { name: "Loading" })).toHaveCount(0);
    await note(page).toHaveURL(({ pathname }) =>
      lands ? lands.test(pathname) : pathname === path
    );
    return { faults, notices: await failureNotices(page) };
  }

  async function onPage(visit: (page: Page) => Promise<void>) {
    test.skip(!context, "Not the browser-journeys API (fails in CI, #4342).");
    if (!context) return;
    const page = await context.newPage();
    try {
      await visit(page);
    } finally {
      await page.close();
    }
  }

  for (const staffPage of PAGES) {
    test(`${staffPage.path} opens without a page error or a blocked file`, () =>
      onPage(async (page) => {
        const { faults, notices } = await open(page, staffPage);
        const { known } = staffPage;
        if (known) {
          expect(
            faults.filter((fault) => known.fault.test(fault)),
            known.why
          ).not.toEqual([]);
          expect([
            ...faults.filter((fault) => !known.fault.test(fault)),
            ...notices,
          ]).toEqual([]);
        } else if (staffPage.lacks) {
          expect(faults).toEqual([]);
          expect(notices, `no ${staffPage.lacks} database here`).not.toEqual(
            []
          );
        } else {
          expect([...faults, ...notices]).toEqual([]);
        }
      }));
  }

  test("a page with planted faults does not pass", () =>
    onPage(async (page) => {
      const planted = "https://planted.example.test/picture.png";
      await page.route(planted, (route) => route.fulfill({ status: 404 }));
      const { faults } = await open(page, { path: "/calendar" });
      expect(faults).toEqual([]);
      await page.evaluate((source) => {
        setTimeout(() => {
          throw new Error("planted");
        }, 0);
        const sheet = document.createElement("link");
        sheet.rel = "stylesheet";
        sheet.href = "/_next/static/planted.css";
        const picture = document.createElement("img");
        picture.src = source;
        document.body.append(sheet, picture);
      }, planted);
      await expect
        .poll(() => [...new Set(faults)].sort())
        .toEqual([
          `file failed: ${ORIGIN}/_next/static/planted.css (${CANCELLED})`,
          `file failed: ${planted} (404)`,
          ...(PRODUCTION
            ? [`file refused by the policy: img-src ${planted}`]
            : []),
          "page error: Error: planted",
        ]);
    }));

  test("a forwarding page may leave a file behind, but not miss one", () =>
    onPage(async (page) => {
      const forwards = { lands: RESOURCES, path: "/coming-soon" };
      const slow = "/_next/static/planted-slow.js";
      const missing = "/_next/static/planted-missing.js";
      const sheet = "/_next/static/planted-landing.css";
      // The first document asks for two files: one that never answers, so it is still
      // on its way when the browser leaves, and one that is not there. The next
      // document waits for that refusal, and misses a style sheet of its own.
      await page.route(`**${slow}`, () => undefined);
      const refused = page.waitForResponse(`**${missing}`);
      await page.route(
        ({ pathname }) => RESOURCES.test(pathname),
        async (route) => {
          if (route.request().isNavigationRequest()) await refused;
          await route.continue();
        }
      );
      await page.addInitScript(
        ({ from, missingScript, missingSheet, slowScript }) => {
          const first = window.location.pathname === from;
          document.addEventListener("DOMContentLoaded", () => {
            for (const source of first ? [slowScript, missingScript] : []) {
              const script = document.createElement("script");
              script.src = source;
              document.body.append(script);
            }
            if (first) return;
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = missingSheet;
            document.body.append(link);
          });
        },
        {
          from: forwards.path,
          missingScript: missing,
          missingSheet: sheet,
          slowScript: slow,
        }
      );
      const asked = page.waitForRequest(`**${slow}`);
      const { faults } = await open(page, forwards);
      expect((await asked).failure()?.errorText).toBe(CANCELLED);
      expect(faults).toContain(`file failed: ${ORIGIN}${missing} (404)`);
      expect(faults).toContain(`file failed: ${ORIGIN}${sheet} (${CANCELLED})`);
      expect(
        faults.filter(
          (fault) => !(fault.includes(missing) || fault.includes(sheet))
        )
      ).toEqual([]);
    }));

  test("a page whose read fails does not pass", () =>
    onPage(async (page) => {
      await page.route(REGISTER_READS, (route) =>
        route.fulfill({ status: 500, json: { detail: "planted" } })
      );
      const { notices } = await open(page, {
        path: "/wxproducts/hourly/month",
      });
      expect(notices).toContain(
        "the page says: The register could not be loaded. Try again shortly."
      );
    }));
});
