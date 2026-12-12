import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface Environment {
  observability: { enabled: boolean };
  vars: Record<string, string>;
}
interface WranglerConfig extends Environment {
  env: { staging: Environment & { name: string } };
  name: string;
}

// The file has whole-line // comments only; URLs inside strings keep their //.
const source = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//"))
  .join("\n");
const config = JSON.parse(source) as WranglerConfig;

describe("wrangler config", () => {
  // Staff pages and redirects carry user ids, emails and organisation ids in
  // URLs, and Workers observability logs request URLs (runbook).
  it("keeps Workers observability off for both Workers", () => {
    expect(config.observability.enabled).toBe(false);
    expect(config.env.staging.observability.enabled).toBe(false);
  });

  it("names two Workers", () => {
    expect(config.name).toBe("admin-web");
    expect(config.env.staging.name).toBe("admin-web-staging");
  });

  it("points each Worker at its own environment's hosts", () => {
    expect(config.vars.AUTH_API_URL).toBe("https://api.barrels.gd");
    expect(config.vars.BOOKINGS_APP_URL).toBe("https://bookings.barrels.gd");
    expect(config.env.staging.vars.AUTH_API_URL).toBe(
      "https://api.staging.barrels.gd"
    );
    expect(config.env.staging.vars.AUTH_APP_URL).toBe(
      "https://auth.staging.barrels.gd"
    );
    expect(config.env.staging.vars.BOOKINGS_APP_URL).toBe(
      "https://bookings.staging.barrels.gd"
    );
  });

  it("trusts one proxy hop (Cloudflare) for the visitor address", () => {
    expect(config.vars.VISITOR_IP_PROXY_HOPS).toBe("1");
    expect(config.env.staging.vars.VISITOR_IP_PROXY_HOPS).toBe("1");
  });
});
