import { afterEach, describe, expect, it, vi } from "vitest";

const SECRET = "session-token-secret-value-01";

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SENTRY_DSN: "https://publickey@o1.ingest.sentry.io/42",
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: "production",
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /csp-report", () => {
  it("forwards a report to Sentry without the query string or path secrets", async () => {
    const sent = vi.fn().mockResolvedValue(new Response(null));
    vi.stubGlobal("fetch", sent);
    const { POST } = await import("./route");
    const response = await POST(
      new Request("https://weather.barrels.gd/csp-report", {
        method: "POST",
        headers: { "content-type": "application/csp-report" },
        body: JSON.stringify({
          "csp-report": {
            "document-uri": `https://weather.barrels.gd/climate/newsletter/preferences/${SECRET}?org=abc&email=a%40b.gd`,
            referrer: `https://weather.barrels.gd/climate/newsletter/preferences?token=${SECRET}`,
            "blocked-uri": "inline",
            "violated-directive": "script-src-elem",
          },
        }),
      })
    );
    expect(response.status).toBe(204);
    expect(sent).toHaveBeenCalledOnce();
    const [url, init] = sent.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("o1.ingest.sentry.io/api/42/security/");
    expect(`${url} ${String(init.body)}`).not.toContain(SECRET);
    expect(String(init.body)).not.toContain("email");
  });
});
