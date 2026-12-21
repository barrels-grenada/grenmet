import type { BrowserContext, Locator, Page, Response } from "@playwright/test";
import { test as base, expect } from "@playwright/test";
import { processEnv } from "../kit/env";
import { claimTotp } from "../kit/totp";
import type {
  BrowserCookie,
  CloudflareAccessCredentials,
} from "./access-headers";
import { accessHeadersFor, acquireAccessCookie } from "./access-headers";
import type { NetworkProfileName } from "./network-profile";
import {
  conditionsFor,
  SLOW_PAINT_DEADLINE_MS,
  scrollsSideways,
} from "./network-profile";
import { formatReport, watchContextHealth } from "./page-health";
import { fillSecret } from "./secret-fill";
import { expectUrl } from "./signed-in-safe";

/**
 * Shared fixtures for the staging journeys. playwright.config.ts reads the
 * environment once and passes it in as options, so specs never read it and no
 * helper prints a credential. Hosts are always on the staging domain.
 */
export interface StagingAccount {
  email: string;
  password: string;
  totpSecret?: string;
}

export interface StagingOptions {
  /**
   * The signed-in journeys' test account; undefined skips them. `totpSecret` is
   * the base32 authenticator secret when the account has two-step verification
   * on (#2899); never printed.
   */
  account: StagingAccount | undefined;
  /**
   * The admin console test account (#2902): a non-superuser holding only the
   * console keys (app.barrels-admin.access, user.read.all, audit.entries.read).
   * Undefined skips the admin journeys. Separate from `account`. Never printed.
   */
  adminAccount: StagingAccount | undefined;
  /**
   * The Cloudflare Access service token (CF_ACCESS_CLIENT_ID and
   * CF_ACCESS_CLIENT_SECRET). Undefined sends nothing. Sent only to https hosts
   * under the staging domain (access-headers.ts); never printed.
   */
  cloudflareAccess: CloudflareAccessCredentials | undefined;
  /**
   * "slow" throttles the browser to the #2872 baseline (400 ms, 400 kbit/s) and
   * records paint and load times; set per project from NETWORK_PROFILE (#2905).
   */
  networkProfile: NetworkProfileName;
  /**
   * HTTP statuses a journey expects the browser to log as "Failed to load
   * resource" (a spec that asserts a real 404 sets `[404]`). Nothing else is
   * silenced; the default is none.
   */
  pageHealthExpectedStatuses: number[];
  /**
   * Opts a spec or describe block out of the page-health check (page-health.ts)
   * with `test.use({ pageHealthOptOut: "why" })`. The reason is required (an
   * empty string does not opt out) and is recorded as a test annotation.
   */
  pageHealthOptOut: string | undefined;
  /**
   * The Printix rehearsal (#2802): set only when PRINTIX_REHEARSAL=1. The file
   * holds the authenticator secret; never printed.
   */
  printixRehearsal:
    | {
        totpFile: string;
        /** PRINTIX_SECOND_GATE_BROWSER: "webkit" (default) or "chromium". */
        secondGateBrowser: "webkit" | "chromium";
      }
    | undefined;
  /** True when STAGING_REQUIRE_ACCOUNT=1 (the release gate): a missing account fails instead of skipping. */
  requireAccount: boolean;
  /**
   * True when STAGING_REQUIRE_ADMIN_ACCOUNT=1: a missing admin account fails instead of
   * skipping. Off in the release gate until STAGING_ADMIN_EMAIL/PASSWORD exist (#4343).
   */
  requireAdminAccount: boolean;
  /** "staging.barrels.gd" unless a rehearsal overrides it. */
  stagingDomain: string;
}

interface PageTimings {
  clientWidth: number;
  firstPaintMs: number | undefined;
  loadMs: number | undefined;
  scrollWidth: number;
}

/** Paint, load and width of the page as it stands now (the last navigation). */
function readTimings(page: Page): Promise<PageTimings> {
  return page.evaluate(() => {
    const paint = performance
      .getEntriesByType("paint")
      .find((entry) => entry.name === "first-contentful-paint");
    const [navigation] = performance.getEntriesByType(
      "navigation"
    ) as PerformanceNavigationTiming[];
    const root = document.documentElement;
    return {
      firstPaintMs: paint ? Math.round(paint.startTime) : undefined,
      loadMs:
        navigation && navigation.loadEventEnd > 0
          ? Math.round(navigation.loadEventEnd)
          : undefined,
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
    };
  });
}

/**
 * The staging hosts a journey may open. Each is asked once per worker for its
 * Access cookie (access-headers.ts). A host that does not exist or does not
 * answer is skipped; `auth` must answer, as every sign-in goes through it.
 */
const ACCESS_HOSTS = [
  "auth",
  "account",
  "admin",
  "bookings",
  "cap",
  "cms",
  "docs",
  "events",
  "games",
  "gms",
  "gmspro",
  "hr",
  "mbia",
  "ops",
  "salesbus",
  "scan",
  "shopkeeper",
  "signal",
  "weather",
];

const accessCookieCache = new Map<string, Promise<BrowserCookie | null>>();
const COOKIE_REFRESH_MARGIN_S = 300;

function cachedAccessCookie(
  host: string,
  domain: string,
  credentials: CloudflareAccessCredentials
): Promise<BrowserCookie | null> {
  const key = `${host}|${credentials.clientId}`;
  const known = accessCookieCache.get(key);
  if (known) {
    return known.then((cookie) => {
      const stale =
        cookie?.expires !== undefined &&
        cookie.expires < Date.now() / 1000 + COOKIE_REFRESH_MARGIN_S;
      if (cookie && !stale) return cookie;
      accessCookieCache.delete(key);
      return cachedAccessCookie(host, domain, credentials);
    });
  }
  const fresh = acquireAccessCookie(host, domain, credentials);
  accessCookieCache.set(key, fresh);
  return fresh;
}

/**
 * Lets a browser context through Cloudflare Access without the token ever
 * entering the browser: Node fetches each staging host with the token and the
 * host-only CF_Authorization cookies Access returns are added to the context.
 * Never sends a header from the browser, so no redirect can carry a secret to
 * production or a third party. Throws a fixed message when the auth host
 * returns no cookie (strict service token authentication may be on, an owner
 * Cloudflare setting). A context a spec opens itself calls this too. No-op
 * without credentials.
 */
export async function seedStagingAccess(
  context: BrowserContext,
  options: {
    credentials: CloudflareAccessCredentials | undefined;
    domain: string;
  }
): Promise<void> {
  const { credentials, domain } = options;
  if (
    !(
      credentials && accessHeadersFor(`https://${domain}/`, domain, credentials)
    )
  ) {
    return;
  }
  const cookies = await Promise.all(
    ACCESS_HOSTS.map((label) =>
      cachedAccessCookie(`${label}.${domain}`, domain, credentials)
    )
  );
  if (!cookies[0]) {
    throw new Error(
      "Cloudflare Access returned no CF_Authorization cookie for the auth host: check the service token and whether strict service token authentication is on."
    );
  }
  await context.addCookies(
    cookies.filter((cookie): cookie is BrowserCookie => cookie !== null)
  );
}

export const test = base.extend<
  StagingOptions & { pageHealth: undefined; slowNetwork: undefined }
>({
  networkProfile: ["none", { option: true }],
  pageHealthOptOut: [undefined, { option: true }],
  pageHealthExpectedStatuses: [[], { option: true }],
  // Every journey fails on an uncaught page error, a console error, a CSP
  // violation or a failed or 5xx request to our own hosts (page-health.ts).
  // The report lists each message and URL; it is also attached to the test.
  pageHealth: [
    async (
      { context, pageHealthOptOut, pageHealthExpectedStatuses },
      use,
      testInfo
    ) => {
      if (pageHealthOptOut?.trim()) {
        testInfo.annotations.push({
          type: "page-health-opt-out",
          description: pageHealthOptOut,
        });
        await use(undefined);
        return;
      }
      const issues = watchContextHealth(context, pageHealthExpectedStatuses);
      await use(undefined);
      if (issues.length === 0) {
        return;
      }
      const report = formatReport(issues);
      // The signed-in project is artifact-free (SIGNED_IN_ARTIFACTS): the
      // report is redacted, but it is still not attached there.
      if (testInfo.project.name !== "signed-in") {
        await testInfo.attach("page-health-report", {
          body: report,
          contentType: "text/plain",
        });
      }
      // A test that already failed keeps its own error; the report is attached.
      // A skipped test (for example one that landed on the Cloudflare Access
      // login) still fails on any issue from our own hosts; only third-party
      // noise from the page it skipped on is let through.
      const skippedOnThirdParty =
        testInfo.status === "skipped" &&
        !issues.some((issue) => issue.ownHost !== false);
      if (testInfo.status === testInfo.expectedStatus && !skippedOnThirdParty) {
        // The report comes from formatReport: scrubText removes tokens, emails,
        // query strings and hashes, but NOT free page text. Safety for a signed-in
        // journey relies on safe-list-reporter.ts printing only line 1 of the error
        // (here the count, never the report) in the signed-in project.
        // guard-allow-redacted
        throw new Error(
          `The page showed ${issues.length} error(s) (page-health.ts):\n${report}`
        );
      }
    },
    { auto: true },
  ],
  // Throttles the page and checks the hard faults only (#2905): no sideways
  // scroll, something painted within the deadline. Times are annotations, never
  // a budget. Chromium only (CDP); a no-op when networkProfile is "none".
  slowNetwork: [
    async ({ page, networkProfile }, use) => {
      const conditions = conditionsFor(networkProfile);
      if (!conditions) {
        await use(undefined);
        return;
      }
      const session = await page.context().newCDPSession(page);
      await session.send("Network.enable");
      await session.send("Network.emulateNetworkConditions", conditions);
      await use(undefined);
      if (page.url() === "about:blank") {
        return;
      }
      const timings = await readTimings(page);
      const info = test.info();
      info.annotations.push(
        { type: "first-paint-ms", description: String(timings.firstPaintMs) },
        { type: "load-ms", description: String(timings.loadMs) }
      );
      expect(
        timings.firstPaintMs !== undefined &&
          timings.firstPaintMs < SLOW_PAINT_DEADLINE_MS,
        "nothing painted within the deadline on the slow profile"
      ).toBe(true);
      expect(
        scrollsSideways(timings),
        "the page scrolls sideways at phone width"
      ).toBe(false);
    },
    { auto: true },
  ],
  account: [undefined, { option: true }],
  adminAccount: [undefined, { option: true }],
  requireAccount: [false, { option: true }],
  requireAdminAccount: [false, { option: true }],
  stagingDomain: ["staging.barrels.gd", { option: true }],
  cloudflareAccess: [undefined, { option: true }],
  // Seeds the host-only Access cookies into the context (seedStagingAccess); the
  // token itself never reaches the browser.
  accessHeaders: [
    async ({ context, cloudflareAccess, stagingDomain }, use) => {
      await seedStagingAccess(context, {
        credentials: cloudflareAccess,
        domain: stagingDomain,
      });
      await use(undefined);
    },
    { auto: true },
  ],
  printixRehearsal: [undefined, { option: true }],
});

export { expect } from "@playwright/test";
// The authenticator helpers moved to the shared kit (tests/kit/totp.ts, #3065).
export { freshTotp } from "../kit/totp";

/**
 * STAGING_TARGET=local runs the same journeys against the locally built journeys
 * stack (scripts/verification/e2e-api.sh and the app builds of
 * .github/workflows/e2e.yml) instead of deployed staging. The staging domain
 * option is then this name, and every app is a loopback port.
 */
export const LOCAL_DOMAIN = "localhost";
export const IS_LOCAL_TARGET = processEnv.STAGING_TARGET === "local";

/** The loopback port of each app a journey names, from docs/ports.md. */
const LOCAL_PORTS: Record<string, number> = {
  auth: 3000,
  // The staff portal host `gms.` is the gaa-admin app; `weather.` is apps/web/gms.
  gms: 3001,
  docs: 3002,
  weather: 3003,
  events: 3009,
  games: 3045,
  cap: 3010,
  admin: 3012,
  gmsdash: 3013,
  bookings: 3015,
  hr: 3016,
  account: 3018,
  salesbus: 3030,
  shopkeeper: 3043,
  scan: 3064,
};

function localOrigin(app: string): string {
  const port = LOCAL_PORTS[app];
  if (port === undefined) {
    throw new Error("No local port is mapped for this app (docs/ports.md).");
  }
  return `http://${LOCAL_DOMAIN}:${port}`;
}

export function host(domain: string, app: string, path = "/"): string {
  if (domain === LOCAL_DOMAIN) {
    return `${localOrigin(app)}${path}`;
  }
  return `https://${app}.${domain}${path}`;
}

/**
 * True when `url` is on the given app: its host starts with `<app>.` on staging
 * (or equals `<app>.<domain>` when the domain is passed), its loopback port on
 * the local target. Use this, never a hostname regex, so a journey asserts the
 * same on both targets.
 */
export function isOnApp(
  url: string | URL,
  app: string,
  domain?: string
): boolean {
  const parsed = new URL(url);
  if (IS_LOCAL_TARGET) {
    return parsed.origin === localOrigin(app);
  }
  return domain === undefined
    ? parsed.hostname.startsWith(`${app}.`)
    : parsed.hostname === `${app}.${domain}`;
}

/** True when the page is now on the given app (see isOnApp). */
export function onApp(page: Page, app: string): boolean {
  return isOnApp(page.url(), app);
}

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\/]/gu;

/**
 * A pattern for `expectUrl(page, ...)` that matches a URL on the given
 * app. On staging it is `^https://<app>\.` (the same patterns the specs used);
 * locally the app's origin.
 *
 * - `path`: the URL must continue at this path (staging: after the host).
 * - `query`: with `path`, the path must be followed by a query string.
 * - `loose`: staging matches `<app>.` anywhere in the URL, as before.
 */
export function appUrl(
  app: string,
  options: { path?: string; query?: boolean; loose?: boolean } = {}
): RegExp {
  const { path, query = false, loose = false } = options;
  const tail = path
    ? `${path.replace(REGEX_SPECIALS, "\\$&")}${query ? "\\?" : "(?:[/?#]|$)"}`
    : "";
  if (IS_LOCAL_TARGET) {
    const origin = localOrigin(app).replace(REGEX_SPECIALS, "\\$&");
    return new RegExp(`^${origin}${tail || "(?:[/?#]|$)"}`, "u");
  }
  if (loose && !path) {
    return new RegExp(`${app}\\.`, "u");
  }
  return new RegExp(`^https://${app}\\.${path ? `[^/]+${tail}` : ""}`, "u");
}

/**
 * Collects uncaught page errors while a journey runs; a journey fails on any.
 * Console warnings are not errors and are ignored.
 */
export function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message.slice(0, 200)));
  return errors;
}

/** The URLs a navigation was redirected through, newest first (the final address is not included). */
export function redirectChain(response: Response | null): string[] {
  const urls: string[] = [];
  let hop = response?.request().redirectedFrom() ?? null;
  while (hop) {
    urls.push(hop.url());
    hop = hop.redirectedFrom();
  }
  return urls;
}

/** Images that finished loading but have no pixels (a broken src). */
export function brokenImages(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.images]
      .filter(
        (image) =>
          image.complete && image.naturalWidth === 0 && image.loading !== "lazy"
      )
      .map((image) => image.currentSrc.slice(0, 120))
  );
}

const MORE_WAYS = /more ways to sign in/iu;
const WITH_PASSWORD = /sign in with a password/iu;
const PASSWORD_HEADING = /^sign in to /iu;
const EMAIL = /email/iu;
const PASSWORD = /password/iu;
const SIGN_IN = /^sign in$/iu;

/**
 * Opens the password form from the one-screen sign-in. For about 150 ms after
 * the "Sign in with a password" link, text typed into Email is lost (#2796), so
 * wait for the "Sign in to ..." heading (the app name, or "your account") and an enabled Email box before returning.
 */
export async function openPasswordSignIn(page: Page): Promise<void> {
  await page.getByText(MORE_WAYS).click();
  await page.getByRole("link", { name: WITH_PASSWORD }).click();
  await expect(
    page.getByRole("heading", { name: PASSWORD_HEADING })
  ).toBeVisible();
  await expect(page.getByLabel(EMAIL).first()).toBeEnabled();
  // Only the password view has this field; the code-first view also has Email.
  await expect(page.getByLabel(PASSWORD).first()).toBeVisible();
}

/**
 * Waits until React has attached to the sign-in form. The form is a server
 * action form: a click before hydration submits it natively, which reloads the
 * same password URL with empty fields and no authenticator step ever appears
 * (#3731). React stores its props on the DOM node once it has hydrated it.
 */
async function waitForFormHydration(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const form = document.querySelector("#password")?.closest("form");
      return (
        !!form &&
        Object.keys(form).some((key) => key.startsWith("__reactProps$"))
      );
    },
    undefined,
    { timeout: STEP_TIMEOUT_MS }
  );
}

/**
 * Waits until the field holds `value`, failing with a fixed message: the
 * `toHaveValue` failure prints the expected value, which is the account email
 * (#3535).
 */
async function expectFieldHolds(field: Locator, value: string): Promise<void> {
  try {
    await expect
      .poll(async () => (await field.inputValue()) === value, {
        timeout: 5000,
      })
      .toBe(true);
  } catch {
    throw new Error("The sign-in field no longer holds the account value");
  }
}

/**
 * Signs in by password from the sign-in page and clicks Sign in. Confirms the
 * Email value stuck before submitting, so a lost keystroke fails here, not as
 * a browser "fill out this field" tooltip. When the account has two-step
 * verification on, enters a fresh authenticator code (#2899).
 */
export async function signInWithPassword(
  page: Page,
  account: StagingAccount
): Promise<void> {
  await openPasswordSignIn(page);
  // Before filling: hydration can reset a controlled field, and a click before
  // it submits the form natively.
  await waitForFormHydration(page);
  const email = page.getByLabel(EMAIL).first();
  await fillSecret(email, account.email, "the email field");
  await expectFieldHolds(email, account.email);
  await fillSecret(
    page.getByLabel(PASSWORD).first(),
    account.password,
    "the password field"
  );
  // Retries, so a late reset of the form is caught before submitting.
  await expectFieldHolds(email, account.email);
  await page.getByRole("button", { name: SIGN_IN }).click();
  if (account.totpSecret) {
    await enterAuthenticatorCode(page, account.totpSecret);
  }
  await answerAgreeScreen(page);
}

const AGREE_PAGE = /\/agree(\?|$)/u;
const AGREE_BUTTON = /^agree$/iu;

/**
 * An account that has not agreed to the current Terms lands on the auth host's
 * /agree screen after its sign-in (#3419). Wait until the sign-in either reaches
 * the portal or shows /agree, then click Agree when it is shown. Mirrors
 * apps/web/auth/e2e/agree.ts.
 */
async function answerAgreeScreen(page: Page): Promise<void> {
  await page.waitForURL(
    (url) => !isOnApp(url, "auth") || AGREE_PAGE.test(url.href),
    { timeout: STEP_TIMEOUT_MS }
  );
  if (AGREE_PAGE.test(page.url())) {
    await page.getByRole("button", { name: AGREE_BUTTON }).click();
  }
}

/**
 * Waits for the authenticator step after a password, or for the redirect away
 * from the auth host (or to /agree) when the account was not asked for a code.
 * Fails when neither happens within STEP_TIMEOUT_MS.
 */
async function enterAuthenticatorCode(
  page: Page,
  secret: string
): Promise<void> {
  const field = page.getByLabel(AUTHENTICATOR_CODE);
  const asked = await Promise.race([
    field
      .waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS })
      .then(() => true),
    page
      .waitForURL((url) => !isOnApp(url, "auth") || AGREE_PAGE.test(url.href), {
        timeout: STEP_TIMEOUT_MS,
      })
      .then(() => false),
  ]);
  if (!asked) {
    return;
  }
  // Each wait for an unused step is added to the test's time limit.
  const code = await claimTotp(secret, {
    onWait: (ms) => test.info().setTimeout(test.info().timeout + ms),
  });
  await fillSecret(field, code, "the authenticator code field");
  await page.getByRole("button", { name: VERIFY_AND_SIGN_IN }).click();
}

const AUTHENTICATOR_CODE = /^authenticator code$/iu;
const VERIFY_AND_SIGN_IN = /^verify and sign in$/iu;
const STEP_TIMEOUT_MS = 15_000;

const AUTH_HOST_URL = appUrl("auth");

/**
 * Opens an app's own sign-in entry (a page that sends a signed-out visitor to
 * the auth host), signs in by password, and waits until the browser is back on
 * the app's host. The caller then opens the page it wants, so each journey's
 * assertions start from a known URL.
 */
export async function signInThroughApp(
  page: Page,
  account: StagingAccount,
  stagingDomain: string,
  app: string,
  entryPath: string
): Promise<void> {
  await page.goto(host(stagingDomain, app, entryPath));
  await expectUrl(page, AUTH_HOST_URL);
  await signInWithPassword(page, account);
  await page.waitForURL((url) => isOnApp(url, app, stagingDomain), {
    timeout: 30_000,
  });
}
