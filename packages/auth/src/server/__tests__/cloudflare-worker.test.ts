import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isCloudflareWorker } from "../cloudflare-worker";

const WEB_APPS = path.resolve(import.meta.dirname, "../../../../../apps/web");
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//gu;
const LINE_COMMENT = /^\s*\/\/.*$/gmu;

function wranglerConfig(app: string): {
  vars?: Record<string, string>;
  env?: Record<string, { vars?: Record<string, string> }>;
} {
  const text = readFileSync(path.join(WEB_APPS, app, "wrangler.jsonc"), "utf8");
  return JSON.parse(text.replace(BLOCK_COMMENT, "").replace(LINE_COMMENT, ""));
}

describe("isCloudflareWorker", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is false on Node.js", () => {
    expect(isCloudflareWorker()).toBe(false);
  });

  it("is true when workerd reports its user agent", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    expect(isCloudflareWorker()).toBe(true);
  });

  it("is true on the explicit flag even when navigator is gone", () => {
    vi.stubGlobal("navigator", undefined);
    vi.stubEnv("BARRELS_RUNTIME", "workers");
    expect(isCloudflareWorker()).toBe(true);
  });

  it("is false for any other flag value", () => {
    vi.stubEnv("BARRELS_RUNTIME", "node");
    expect(isCloudflareWorker()).toBe(false);
  });
});

describe("every Worker sets BARRELS_RUNTIME=workers", () => {
  const apps = readdirSync(WEB_APPS).filter((app) => {
    try {
      readFileSync(path.join(WEB_APPS, app, "wrangler.jsonc"));
      return true;
    } catch {
      return false;
    }
  });

  it("finds the Workers apps", () => {
    expect(apps.length).toBeGreaterThanOrEqual(6);
  });

  it.each(apps)("%s sets it for production and staging", (app) => {
    const config = wranglerConfig(app);
    expect(config.vars?.BARRELS_RUNTIME).toBe("workers");
    expect(config.env?.staging?.vars?.BARRELS_RUNTIME).toBe("workers");
  });
});
