import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hrAppHref } from "./hr-app-link";

interface WranglerConfig {
  env: { staging: { vars: Record<string, string> } };
  vars: Record<string, string>;
}

// The file has whole-line // comments only; URLs inside strings keep their //.
const source = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//"))
  .join("\n");
const config = JSON.parse(source) as WranglerConfig;

describe("wrangler vars", () => {
  // The Docker service sets HR_APP_URL. Without it the Worker drops the portal's
  // link to the HR app without an error.
  it("links to the HR app in production, as Docker does", () => {
    expect(hrAppHref(config.vars.HR_APP_URL)).toBe("https://hr.barrels.gd/");
  });

  it("links to the HR app on staging, as Docker does", () => {
    expect(hrAppHref(config.env.staging.vars.HR_APP_URL)).toBe(
      "https://hr.staging.barrels.gd/"
    );
  });
});
