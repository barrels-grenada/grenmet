import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Next.js puts the server hook into the standalone output only when
// `instrumentation.ts` sits next to the `app` folder. At the app root the build
// still passes, but the deployed server never starts Sentry.
const WEB = join(
  resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../.."),
  "apps/web"
);
const FILE = "instrumentation.ts";
const apps = readdirSync(WEB).filter(
  (app) =>
    existsSync(join(WEB, app, "sentry.server.config.ts")) &&
    existsSync(join(WEB, app, "src/app"))
);

describe("server instrumentation location", () => {
  it("finds the apps that report server errors", () => {
    expect(apps).toContain("hr");
    expect(apps).toContain("gms");
  });

  it.each(apps)("%s keeps instrumentation.ts next to src/app", (app) => {
    expect(existsSync(join(WEB, app, "src", FILE))).toBe(true);
    expect(existsSync(join(WEB, app, FILE))).toBe(false);
  });
});
