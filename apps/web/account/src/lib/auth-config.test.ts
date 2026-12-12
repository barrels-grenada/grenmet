import { afterEach, describe, expect, it, vi } from "vitest";

const SECRET = "wipay-test-shared-secret-0123456789abcdef";

async function loadConfig() {
  vi.resetModules();
  const { getAuthConfig } = await import("@/lib/auth-config");
  return getAuthConfig();
}

describe("getAuthConfig visitor forwarding", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("forwards no visitor address without the shared secret (Docker)", async () => {
    vi.stubEnv("TRUSTED_WEB_SECRET", "");
    const config = await loadConfig();
    expect(config.trustedWebSecret).toBeUndefined();
  });

  it("passes the shared secret when set (Worker)", async () => {
    vi.stubEnv("TRUSTED_WEB_SECRET", SECRET);
    const config = await loadConfig();
    expect(config.trustedWebSecret).toBe(SECRET);
  });
});
