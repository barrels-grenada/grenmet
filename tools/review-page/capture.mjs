// Runs one app's flows with Playwright: per step a screenshot, the redirect
// hops, load time and console/network errors; per flow and viewport a trace.
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { stepLabel } from "./flows.mjs";

export const VIEWPORTS = [
  { height: 844, name: "phone", width: 390 },
  { height: 900, name: "desktop", width: 1280 },
];
const STEP_TIMEOUT_MS = 60_000;
const MAX_URL = 180;
const IGNORED = /\/favicon\.ico(?:\?|$)|\.map(?:\?|$)/u;

/** Drops any user:password@ part and clips. */
export function cleanUrl(url) {
  let text = url;
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    text = parsed.href;
  } catch {
    // not a URL (data:, about:blank): keep as is
  }
  return text.length > MAX_URL ? `${text.slice(0, MAX_URL)}…` : text;
}
const clip = cleanUrl;
const USERINFO = /\/\/[^/\s:@]+:[^/\s@]+@/gu;

/** Removes any //user:pass@ from free text (console and network messages). */
export const redact = (text) => String(text).replace(USERINFO, "//");

const STAGING_DOMAIN = "staging.barrels.gd";

/**
 * True only for https URLs on exactly staging.barrels.gd or a subdomain: no
 * port, no userinfo, no http, no look-alike host. Mirrors `onStagingHost` in
 * scripts/production/smoke.mjs.
 */
export function onStagingHost(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === "" &&
    (parsed.hostname === STAGING_DOMAIN ||
      parsed.hostname.endsWith(`.${STAGING_DOMAIN}`))
  );
}

/**
 * Cloudflare Access service-token headers for `url`, or undefined when the
 * request must not carry them (no token, or not a staging host).
 */
export function accessHeadersFor(url, token) {
  if (!(token?.clientId && token.clientSecret && onStagingHost(url))) return;
  return {
    "CF-Access-Client-Id": token.clientId,
    "CF-Access-Client-Secret": token.clientSecret,
  };
}

/** Parses the token file: client id on line 1, client secret on line 2. */
export function parseAccessToken(raw) {
  const [clientId, clientSecret] = String(raw ?? "")
    .split("\n")
    .map((line) => line.trim());
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
]);
const DROPPED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);
const ROUTE_TIMEOUT_MS = 30_000;

const INTEGER = /^-?\d+$/u;
const LEADING_DOT = /^\./u;
const SAME_SITE = { lax: "Lax", none: "None", strict: "Strict" };

/** Applies one Set-Cookie attribute to the cookie, or to `found` for Domain and Path. */
function applyAttribute(cookie, found, key, value, now) {
  if (key === "domain" && value) found.domain = value;
  else if (key === "path" && value.startsWith("/")) found.path = value;
  else if (key === "secure") cookie.secure = true;
  else if (key === "httponly") cookie.httpOnly = true;
  else if (key === "samesite" && value.toLowerCase() in SAME_SITE)
    cookie.sameSite = SAME_SITE[value.toLowerCase()];
  else if (key === "max-age" && INTEGER.test(value))
    cookie.expires = Math.floor(now / 1000) + Number(value);
  else if (key === "expires" && cookie.expires === undefined) {
    const time = Date.parse(value);
    if (!Number.isNaN(time)) cookie.expires = Math.floor(time / 1000);
  }
}

/**
 * Parses one Set-Cookie value into a Playwright cookie, keeping every
 * attribute (HttpOnly, Secure, SameSite, Expires/Max-Age, Path, Domain).
 * Same attribute rules as parseHostCookie in tests/staging/access-headers.ts,
 * except that the Domain attribute is honoured here. Null when malformed.
 */
export function parseSetCookie(header, requestUrl, now = Date.now()) {
  const [pair, ...attributes] = header.split(";").map((part) => part.trim());
  const equals = pair?.indexOf("=") ?? -1;
  if (!pair || equals <= 0) return null;
  const cookie = { name: pair.slice(0, equals), value: pair.slice(equals + 1) };
  const found = {};
  for (const attribute of attributes) {
    const index = attribute.indexOf("=");
    const key = (index < 0 ? attribute : attribute.slice(0, index))
      .trim()
      .toLowerCase();
    const value = index < 0 ? "" : attribute.slice(index + 1).trim();
    applyAttribute(cookie, found, key, value, now);
  }
  const { domain, path } = found;
  const host = new URL(requestUrl).hostname;
  if (domain) {
    const bare = domain.replace(LEADING_DOT, "").toLowerCase();
    const matches =
      (host === bare || host.endsWith(`.${bare}`)) && bare.includes(".");
    if (!matches) return null;
  }
  return { ...cookie, domain: domain ?? host, path: path ?? "/" };
}

/**
 * Decides one routed request. Not a staging host (or no token): "fallback", the
 * browser sends it untouched. Staging: Node's fetch sends it with the Access
 * headers and redirect "manual", and the response goes back to the browser as it
 * is, so a 3xx to another host is followed by the browser and routed again with
 * no token. Failures become "abort" with the error dropped, so no message or log
 * can carry the token. Playwright's route.continue({headers}) is not used: its
 * headers would follow redirects off the staging domain.
 */
export async function routeAccessRequest(request, token, fetchImpl = fetch) {
  const extra = accessHeadersFor(request.url, token);
  if (!extra) return { kind: "fallback" };
  const headers = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (!DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) headers[name] = value;
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  try {
    const upstream = await fetchImpl(request.url, {
      body: hasBody ? (request.body ?? undefined) : undefined,
      headers: { ...headers, ...extra },
      method: request.method,
      redirect: "manual",
      signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
    });
    const body = new Uint8Array(await upstream.arrayBuffer());
    const responseHeaders = {};
    upstream.headers.forEach((value, name) => {
      if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders[name] = value;
    });
    return {
      body,
      headers: responseHeaders,
      kind: "fulfill",
      setCookies: upstream.headers.getSetCookie(),
      status: upstream.status,
    };
  } catch {
    // Discarded on purpose: the message or cause may echo the token.
    return { kind: "abort" };
  }
}

/** Routes every browser request of the context through routeAccessRequest. */
async function addAccessHeaders(context, token) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    const decision = await routeAccessRequest(
      {
        body: request.postDataBuffer(),
        headers: await request.allHeaders(),
        method: request.method(),
        url: request.url(),
      },
      token
    );
    if (decision.kind === "fallback") return route.continue();
    if (decision.kind === "abort") return route.abort();
    const cookies = decision.setCookies.flatMap((line) => {
      const cookie = parseSetCookie(line, request.url());
      return cookie ? [cookie] : [];
    });
    if (cookies.length > 0) await context.addCookies(cookies);
    return route.fulfill({
      body: Buffer.from(decision.body),
      headers: decision.headers,
      status: decision.status,
    });
  });
}

async function runStep(page, step, baseUrl, current) {
  if (step.action === "goto") {
    await page.goto(new URL(step.path, baseUrl).href, {
      timeout: STEP_TIMEOUT_MS,
      waitUntil: "load",
    });
  } else if (step.action === "click") {
    await page.click(step.selector, { timeout: STEP_TIMEOUT_MS });
  } else if (step.action === "fill") {
    await page.fill(step.selector, step.value, { timeout: STEP_TIMEOUT_MS });
  } else {
    if (step.selector) {
      const locator = page.locator(step.selector).first();
      await locator.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
      if (step.text) {
        const text = await locator.textContent();
        if (!text.includes(step.text))
          throw new Error(`"${step.selector}" does not contain "${step.text}"`);
      }
    }
    if (step.urlContains && !page.url().includes(step.urlContains))
      throw new Error(
        `url ${clip(page.url())} does not contain "${step.urlContains}"`
      );
  }
  await page
    .waitForLoadState("load", { timeout: STEP_TIMEOUT_MS })
    .catch(() => undefined);
  current.finalUrl = page.url();
}

async function runFlow(
  browser,
  { app, flow, baseUrl, viewport, outDir, token }
) {
  const context = await browser.newContext({
    colorScheme: "light",
    viewport: { height: viewport.height, width: viewport.width },
  });
  // Traces are unsanitised and get served, so they are off with a token.
  const tracing = !token;
  if (tracing)
    await context.tracing.start({ screenshots: true, snapshots: true });
  if (token) await addAccessHeaders(context, token);
  const page = await context.newPage();
  let current = { consoleErrors: [], hops: [], networkErrors: [] };
  page.on("console", (message) => {
    if (message.type() === "error")
      current.consoleErrors.push(redact(message.text()).slice(0, 300));
  });
  page.on("pageerror", (error) =>
    current.consoleErrors.push(
      `uncaught: ${redact(error.message).slice(0, 300)}`
    )
  );
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "failed";
    if (!(IGNORED.test(request.url()) || failure.includes("ERR_ABORTED")))
      current.networkErrors.push(`${failure} ${clip(request.url())}`);
  });
  page.on("response", (response) => {
    const request = response.request();
    if (
      request.isNavigationRequest() &&
      response.frame() === page.mainFrame()
    ) {
      current.hops.push({
        status: response.status(),
        url: clip(response.url()),
      });
    } else if (response.status() >= 400 && !IGNORED.test(response.url())) {
      current.networkErrors.push(
        `${response.status()} ${clip(response.url())}`
      );
    }
  });

  const prefix = `${flow.id}-${viewport.name}`;
  const steps = [];
  for (const [index, step] of flow.steps.entries()) {
    current = { consoleErrors: [], hops: [], networkErrors: [] };
    const started = Date.now();
    let error;
    try {
      await runStep(page, step, baseUrl, current);
    } catch (caught) {
      error = redact(String(caught.message ?? caught))
        .split("\n")[0]
        .slice(0, 300);
    }
    const durationMs = Date.now() - started;
    const screenshot = `${app}/${prefix}-${String(index + 1).padStart(2, "0")}.png`;
    await page
      .screenshot({ path: join(outDir, screenshot) })
      .catch(() => undefined);
    const loadMs = await page
      .evaluate(() => {
        const entry = performance.getEntriesByType("navigation")[0];
        return entry ? Math.round(entry.loadEventEnd) : null;
      })
      .catch(() => null);
    steps.push({
      consoleErrors: current.consoleErrors,
      durationMs,
      error,
      finalUrl: current.finalUrl,
      hops: current.hops,
      label: stepLabel(step),
      loadMs,
      networkErrors: current.networkErrors,
      screenshot,
    });
    if (error) break;
  }
  const trace = tracing ? `${app}/${prefix}-trace.zip` : undefined;
  if (trace) await context.tracing.stop({ path: join(outDir, trace) });
  await context.close();
  return { steps, trace, viewport };
}

/**
 * Launches the pinned Chromium; when that build is not downloaded yet, falls
 * back to the newest headless shell already in the Playwright cache.
 */
function launchChromium(chromium) {
  if (existsSync(chromium.executablePath())) return chromium.launch();
  const cache = join(homedir(), ".cache/ms-playwright");
  const shells = existsSync(cache)
    ? readdirSync(cache)
        .filter((name) => name.startsWith("chromium_headless_shell-"))
        .sort()
        .reverse()
    : [];
  for (const name of shells) {
    const executablePath = join(
      cache,
      name,
      "chrome-headless-shell-linux64/chrome-headless-shell"
    );
    if (existsSync(executablePath)) return chromium.launch({ executablePath });
  }
  return chromium.launch();
}

/** Captures every flow of one parsed flow file at both viewports. */
export async function captureApp({
  parsed,
  baseUrl,
  outDir,
  accessToken,
  onProgress,
}) {
  const require = createRequire(import.meta.url);
  const { chromium } = require("@playwright/test");
  mkdirSync(join(outDir, parsed.app), { recursive: true });
  // The token goes only with the staging host's own requests; local targets get none.
  const token = onStagingHost(baseUrl) ? accessToken : undefined;
  const browser = await launchChromium(chromium);
  try {
    const flows = [];
    for (const flow of parsed.flows) {
      const runs = [];
      for (const viewport of VIEWPORTS) {
        onProgress?.(`${parsed.app} / ${flow.id} / ${viewport.name}`);
        runs.push(
          await runFlow(browser, {
            app: parsed.app,
            baseUrl,
            token,
            flow,
            outDir,
            viewport,
          })
        );
      }
      flows.push({ app: parsed.app, id: flow.id, name: flow.name, runs });
    }
    return flows;
  } finally {
    await browser.close();
  }
}
