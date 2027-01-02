// Screenshots of one signed-in or public page at 390 and 1280 px, light and dark.
//
//   node .claude/skills/verify/cloud-shots.mjs <url> [--as <email> --password <pw> --cookie <name>]
//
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
const flag = (name) => {
  const at = rest.indexOf(`--${name}`);
  return at < 0 ? undefined : rest[at + 1];
};
if (!url) {
  throw new Error("usage: cloud-shots.mjs <url> [--as --password --cookie]");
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
