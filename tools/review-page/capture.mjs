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

/** Drops any user:password@ part (staging redirects echo basic auth) and clips. */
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

/** Basic-auth credentials only for the staging hosts. */
export function credentialsFor(baseUrl, raw) {
  if (!raw) return;
  if (!new URL(baseUrl).hostname.endsWith(".staging.barrels.gd")) return;
  const text = raw.trim();
  const at = text.indexOf(":");
  if (at < 1) return;
  return { password: text.slice(at + 1), username: text.slice(0, at) };
}

const STAGING_SUFFIX = ".staging.barrels.gd";

/** True when a basic-auth challenge comes from one of our staging hosts. */
export const isStagingHost = (host) =>
  host.endsWith(STAGING_SUFFIX) && !host.includes("@");

/**
 * Answers basic-auth challenges, and only those from `*.staging.barrels.gd`
 * (the app host and the sign-in host sit behind the same auth, and redirects
 * between them cannot be intercepted with route()). Credentials never go to
 * any other host.
 */
async function answerStagingChallenges(context, page, credentials) {
  const client = await context.newCDPSession(page);
  client.on("Fetch.requestPaused", (event) =>
    client.send("Fetch.continueRequest", { requestId: event.requestId })
  );
  client.on("Fetch.authRequired", (event) => {
    const host = new URL(event.request.url).hostname;
    const response = isStagingHost(host)
      ? { response: "ProvideCredentials", ...credentials }
      : { response: "CancelAuth" };
    client.send("Fetch.continueWithAuth", {
      authChallengeResponse: response,
      requestId: event.requestId,
    });
  });
  await client.send("Fetch.enable", {
    handleAuthRequests: true,
    patterns: [{ urlPattern: `*${STAGING_SUFFIX}*` }],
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
  { app, flow, baseUrl, viewport, outDir, credentials }
) {
  const context = await browser.newContext({
    colorScheme: "light",
    viewport: { height: viewport.height, width: viewport.width },
  });
  // Traces are unsanitised and get served, so they are off with credentials.
  const tracing = !credentials;
  if (tracing)
    await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  if (credentials) await answerStagingChallenges(context, page, credentials);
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
  basicAuth,
  onProgress,
}) {
  const require = createRequire(import.meta.url);
  const { chromium } = require("@playwright/test");
  mkdirSync(join(outDir, parsed.app), { recursive: true });
  const credentials = credentialsFor(baseUrl, basicAuth);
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
            credentials,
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
