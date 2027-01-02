// Screenshots of one signed-in or public page at 390 and 1280 px, light and dark.
//
//   node .claude/skills/verify/cloud-shots.mjs <url> [--as <email> --password <pw> --cookie <name>]
//     [--fill "<label>=<text>"]... [--press "<button>"] [--see "<text>"]
//
// --fill and --press act once, before the first picture; the page is then loaded
// again, so every picture shows what was kept. --see must be on each of them.
// Made-up accounts on this machine only. Pictures go to /tmp/verify-shots. Each
// line reports what the picture does not show: where the page ended up, sideways
// scroll, page errors and failed requests. Exit 1 if any of them is wrong.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// The container's own Playwright: it matches the installed Chromium.
const { chromium } = require("/opt/node-tools/node_modules/playwright");

const API = "http://127.0.0.1:8000/api/v1";
const OUT = "/tmp/verify-shots";

const [url, ...rest] = process.argv.slice(2);
// Every value given for a flag, in order.
const flags = (name) =>
  rest.flatMap((arg, at) => (arg === `--${name}` ? [rest[at + 1]] : []));
const flag = (name) => flags(name)[0];
if (!url) {
  throw new Error("usage: cloud-shots.mjs <url> [--as --password --cookie] [--fill --press --see]");
}
const target = new URL(url);
if (!["localhost", "127.0.0.1"].includes(target.hostname)) {
  throw new Error("local addresses only");
}

let session;
if (flag("as")) {
  const answer = await fetch(`${API}/auth/sessions`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: flag("as"),
      password: flag("password"),
      client_type: "web",
    }),
  });
  if (!answer.ok) {
    throw new Error(`sign-in answered ${answer.status}`);
  }
  session = (await answer.json()).session_token;
}

mkdirSync(OUT, { recursive: true });
const name = target.pathname.replaceAll(/[^a-z0-9]+/giu, "-").slice(0, 60);
const browser = await chromium.launch();
let bad = 0;
let acted = false;

// Labels and button names are matched exactly, as a person reads them. Returns
// what went wrong.
async function act(page) {
  const button = page.getByRole("button", { name: flag("press"), exact: true });
  // Before React has taken over the page, typed text is wiped and a press does
  // nothing at all. It marks each element it owns with a `__react` property.
  await button.waitFor();
  await page.waitForFunction(
    (element) => Object.keys(element).some((key) => key.startsWith("__react")),
    await button.elementHandle()
  );
  for (const pair of flags("fill")) {
    const at = pair.indexOf("=");
    await page
      .getByLabel(pair.slice(0, at), { exact: true })
      .fill(pair.slice(at + 1));
  }
  let sent = 0;
  const count = (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && path !== "/auth/lock") {
      sent += 1;
    }
  };
  page.on("request", count);
  await button.click();
  await page.waitForLoadState("networkidle");
  // A press can answer after the network looks quiet in a dev server.
  await page.waitForTimeout(3000);
  page.off("request", count);
  await page.reload({ waitUntil: "load" });
  return sent ? [] : ["the press sent nothing"];
}

for (const width of [390, 1280]) {
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width, height: width < 600 ? 844 : 900 },
      colorScheme,
    });
    // The apps' own theme switch wins over the browser's colour scheme.
    const cookies = [{ name: "theme_mode", value: colorScheme }];
    if (session) {
      cookies.push({ name: flag("cookie"), value: session });
    }
    await context.addCookies(
      cookies.map((cookie) => ({
        ...cookie,
        domain: target.hostname,
        path: "/",
        sameSite: "Lax",
      }))
    );
    const page = await context.newPage();
    const faults = [];
    page.on("pageerror", (error) => faults.push(`page: ${error.message}`));
    page.on("console", (message) => {
      // A failed request is reported below, with its path.
      const text = message.text();
      if (
        message.type() === "error" &&
        !text.startsWith("Failed to load resource")
      ) {
        faults.push(`console: ${text.slice(0, 200)}`);
      }
    });
    page.on("response", (response) => {
      const path = new URL(response.url()).pathname;
      // The lock check answers 404 to a session made straight at the API, as
      // here: it belongs to no staff app.
      const expected = response.status() === 404 && path === "/auth/lock";
      if (response.status() >= 400 && !expected) {
        faults.push(`${response.status()} ${path}`);
      }
    });
    // A dev server compiles a page on its first visit.
    await page.goto(url, { waitUntil: "load", timeout: 180_000 });
    await page.waitForLoadState("networkidle").catch(() => {
      faults.push("network never went quiet");
    });
    if (flag("press") && !acted) {
      acted = true;
      faults.push(...(await act(page)));
      await page.waitForLoadState("networkidle").catch(() => {
        faults.push("network never went quiet");
      });
    }
    const ended = new URL(page.url()).pathname;
    if (ended !== target.pathname) {
      faults.push(`ended on ${ended}`);
    }
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
    if (overflow > 0) {
      faults.push(`scrolls sideways by ${overflow}px`);
    }
    const wanted = flag("see");
    if (wanted && !(await page.getByText(wanted).first().isVisible())) {
      faults.push(`does not show "${wanted}"`);
    }
    const file = `${OUT}/${name}-${width}-${colorScheme}.png`;
    await page.screenshot({ path: file, fullPage: true });
    // A refusal or an empty state is a healthy page to every check above.
    const heading = await page
      .locator("h1")
      .first()
      .innerText({ timeout: 2000 })
      .catch(() => "(no heading)");
    console.log(file, `"${heading}"`, faults.length ? faults : "no faults");
    bad += faults.length;
    await context.close();
  }
}

await browser.close();
process.exitCode = bad ? 1 : 0;
