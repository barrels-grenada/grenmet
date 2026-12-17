// Which web apps and routes a pull request's UI smoke should open (#2760).
// Pure functions plus a small CLI: changed file names on stdin, JSON plan out.
// The CLI skips files the checkout no longer has (a deleted page has no route to open).

import { existsSync } from "node:fs";

// Apps that already have a Playwright setup (the "Browser journeys" workflow
// builds exactly these) and the port each one's `pnpm start` serves.
export const SMOKE_APPS = {
  auth: 3000,
  "gaa-admin": 3001,
  gms: 3003,
  cap: 3010,
  bookings: 3015,
};

export const MAX_ROUTES = 12;

// Every app but auth sends a signed-out visitor to the auth app, so its smoke
// starts auth too. Without it the redirect never lands and Playwright waits
// out its timeout before a single page is opened (#2946).
export function smokeServers(app) {
  if (!(app in SMOKE_APPS)) throw new Error(`No UI smoke setup for ${app}`);
  const serve = (name) => ({
    command: `pnpm --filter @barrelsgd/web-${name} start`,
    url: `http://localhost:${SMOKE_APPS[name]}`,
    reuseExistingServer: false,
    timeout: 180_000,
  });
  return app === "auth" ? [serve("auth")] : [serve("auth"), serve(app)];
}

const appFile = /^apps\/web\/([^/]+)\/(.+)$/u;
// Dynamic ([id]), parallel (@slot) and intercepting ((.)x, (..)x) segments.
const dynamicSegment = /^(?:[[@]|\(\.)/u;
const pageFile = /^src\/app\/(?:(.*)\/)?page\.tsx$/u;

// Route for an app-relative page file, or null for a dynamic page we cannot open.
export function routeOfPage(relative) {
  const match = pageFile.exec(relative);
  if (!match) return null;
  const segments = (match[1] ?? "")
    .split("/")
    .filter((s) => s && !(s.startsWith("(") && s.endsWith(")")));
  if (segments.some((s) => dynamicSegment.test(s) || s.startsWith("_")))
    return null;
  return `/${segments.join("/")}`;
}

export function buildPlan(files) {
  const touched = new Map();
  for (const file of files) {
    const match = appFile.exec(file);
    if (!match) continue;
    const [, app, relative] = match;
    if (!touched.has(app)) touched.set(app, new Set(["/"]));
    const route = routeOfPage(relative);
    if (route) touched.get(app).add(route);
  }
  const apps = [];
  const unsupported = [];
  for (const [app, routes] of [...touched].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (app in SMOKE_APPS)
      apps.push({
        app,
        port: SMOKE_APPS[app],
        routes: [...routes].sort().slice(0, MAX_ROUTES),
      });
    else unsupported.push(app);
  }
  return { apps, unsupported };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const plan = buildPlan(
    input
      .split("\n")
      .filter(Boolean)
      .filter((file) => existsSync(file))
  );
  process.stdout.write(
    `${JSON.stringify({ ...plan, any: plan.apps.length + plan.unsupported.length })}\n`
  );
}
