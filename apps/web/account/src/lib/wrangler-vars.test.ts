import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface WranglerConfig {
  compatibility_flags: string[];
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
  // ownOrigin reads ACCOUNT_APP_URL; without it the Worker falls back to the
  // localhost default, which fails the production check at startup.
  it("sets the account's own origin for production", () => {
    expect(config.vars.ACCOUNT_APP_URL).toBe("https://account.barrels.gd");
  });

  it("sets the account's own origin for staging", () => {
    expect(config.env.staging.vars.ACCOUNT_APP_URL).toBe(
      "https://account.staging.barrels.gd"
    );
  });
});

it("lets a route see that the browser has left", () => {
  expect(config.compatibility_flags).toContain("enable_request_signal");
});
