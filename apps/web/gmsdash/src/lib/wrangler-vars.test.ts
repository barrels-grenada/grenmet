import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface WranglerConfig {
  assets: { run_worker_first?: boolean };
  env: {
    staging: {
      assets: { run_worker_first?: boolean };
      main?: string;
      vars: Record<string, string>;
    };
  };
  main: string;
  vars: Record<string, string>;
}

// The file has whole-line // comments only; URLs inside strings keep their //.
const source = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//"))
  .join("\n");
const config = JSON.parse(source) as WranglerConfig;

describe("wrangler vars", () => {
  // env.ts reads these on the Worker; without AUTH_APP_URL the sign-in hand-off
  // goes to the localhost default.
  it("points production at the production auth and API hosts", () => {
    expect(config.vars.AUTH_APP_URL).toBe("https://auth.barrels.gd");
    expect(config.vars.AUTH_API_URL).toBe("https://api.barrels.gd");
  });

  it("points staging at the staging auth and API hosts", () => {
    const vars = config.env.staging.vars;
    expect(vars.AUTH_APP_URL).toBe("https://auth.staging.barrels.gd");
    expect(vars.AUTH_API_URL).toBe("https://api.staging.barrels.gd");
  });

  it("links each environment to its own weather site", () => {
    expect(config.vars.NEXT_PUBLIC_GMS_APP_URL).toBe(
      "https://weather.barrels.gd"
    );
    expect(config.env.staging.vars.NEXT_PUBLIC_GMS_APP_URL).toBe(
      "https://weather.staging.barrels.gd"
    );
  });

  // Staging does not inherit vars: each environment must set the Worker flag
  // and the one Cloudflare hop, or visitor headers are trusted wrongly.
  it("sets the Worker flag and one proxy hop in both environments", () => {
    for (const vars of [config.vars, config.env.staging.vars]) {
      expect(vars.BARRELS_RUNTIME).toBe("workers");
      expect(vars.VISITOR_IP_PROXY_HOPS).toBe("1");
    }
  });

  // The staging password gate (#3638) is the staging entry point only.
  it("gates staging through its own entry and production through the body limit entry", () => {
    expect(config.main).toBe("body-limit-worker.mjs");
    expect(config.assets.run_worker_first).toBeUndefined();
    expect(config.env.staging.main).toBe("staging-worker.mjs");
    expect(config.env.staging.assets.run_worker_first).toBe(true);
  });
});
