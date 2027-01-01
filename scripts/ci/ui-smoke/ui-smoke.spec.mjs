// Opens each planned route at phone and desktop width, light and dark, and
// records what a person would notice: errors, a bad status, a layout shift.
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { problemsOf, redirectedToSignIn } from "./verdict.mjs";

const app = process.env.UI_SMOKE_APP ?? "";
const routes = JSON.parse(process.env.UI_SMOKE_ROUTES ?? "[]");
const out = path.resolve(process.env.UI_SMOKE_OUT ?? "ui-smoke-out");
const widths = [
  { name: "390", width: 390, height: 844 },
  { name: "1440", width: 1440, height: 900 },
];
const schemes = ["light", "dark"];

mkdirSync(path.join(out, app), { recursive: true });

for (const route of routes)
  for (const { name, width, height } of widths)
    for (const colorScheme of schemes) {
      const variant = `${name}px ${colorScheme}`;
      test(`${route} ${variant}`, async ({ browser }) => {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme,
        });
        const page = await context.newPage();
        const pageErrors = [];
        const consoleErrors = [];
        page.on("pageerror", (e) => pageErrors.push(e.message));
        page.on("console", (m) => {
          if (m.type() === "error") consoleErrors.push(m.text());
        });
        await page.addInitScript(() => {
          window.__shift = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries())
              if (!entry.hadRecentInput) window.__shift += entry.value;
          }).observe({ type: "layout-shift", buffered: true });
        });
        const response = await page.goto(route, { waitUntil: "load" });
        // A request that never answers must not use up the whole test: the checks
        // below run either way.
        await page
          .waitForLoadState("networkidle", { timeout: 10_000 })
          .catch(() => undefined);
        await page.waitForTimeout(1000);
        const finalUrl = page.url();
        const layoutShift = await page.evaluate(() => window.__shift ?? 0);
        const slug = `${route === "/" ? "home" : route.slice(1).replaceAll("/", "-")}-${name}-${colorScheme}`;
        await page.screenshot({
          path: path.join(out, app, `${slug}.png`),
          fullPage: true,
        });
        await context.close();
        const redirected = redirectedToSignIn(
          route,
          new URL(finalUrl).pathname
        );
        const problems = problemsOf({
          status: response?.status(),
          pageErrors,
          consoleErrors,
          layoutShift,
        });
        appendFileSync(
          path.join(out, "results.jsonl"),
          `${JSON.stringify({ app, route, variant, problems, redirected })}\n`
        );
        expect(problems).toEqual([]);
      });
    }
