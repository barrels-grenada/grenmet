import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "wipay-test-shared-secret-0123456789abcdef";

async function loadConfig() {
  vi.resetModules();
  const { getAuthConfig } = await import("@/lib/auth-config");
  return getAuthConfig();
}

describe("getAuthConfig visitor forwarding", () => {
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "resend-test-key-01");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("forwards no visitor address without the shared secret (Docker)", async () => {
    vi.stubEnv("TRUSTED_WEB_SECRET", "");
    const config = await loadConfig();
    expect(config.trustedWebSecret).toBeFalsy();
  });

  it("passes the shared secret and proxy hops when set (Worker)", async () => {
    vi.stubEnv("TRUSTED_WEB_SECRET", SECRET);
    vi.stubEnv("VISITOR_IP_PROXY_HOPS", "1");
    const config = await loadConfig();
    expect(config.trustedWebSecret).toBe(SECRET);
    expect(Number(config.visitorProxyHops)).toBe(1);
  });
});
