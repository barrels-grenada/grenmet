import { describe, expect, it, vi } from "vitest";
import {
  createCspReportHandler,
  scrubCspReport,
  scrubReportUrl,
} from "./csp-report";

const DSN = "https://publickey@o1.ingest.sentry.io/42";
const TOKEN = "Zk3-secretTOKEN_9f8e7d6c5b4a";

describe("scrubReportUrl", () => {
  it("drops the token, query, fragment and credentials", () => {
    expect(
      scrubReportUrl(
        `https://bookings.barrels.gd/sea-salt/booking/${TOKEN}?email=a@b.gd#x`
      )
    ).toBe("https://bookings.barrels.gd/sea-salt/booking/…");
    expect(scrubReportUrl(`https://u:p@x.gd/reminders/stop/${TOKEN}`)).toBe(
      "https://x.gd/reminders/stop/…"
    );
    expect(scrubReportUrl(`https://x.gd/files/${TOKEN}`)).toBe(
      "https://x.gd/files/:id"
    );
    expect(
      scrubReportUrl("https://auth.barrels.gd/reset-password?token=abc1")
    ).toBe("https://auth.barrels.gd/reset-password");
  });

  it("keeps keywords and reduces other schemes to the scheme", () => {
    expect(scrubReportUrl("inline")).toBe("inline");
    expect(scrubReportUrl("eval")).toBe("eval");
    expect(scrubReportUrl(`data:text/plain;base64,${TOKEN}`)).toBe("data:");
    expect(scrubReportUrl("blob:https://x.gd/abc-123")).toBe("blob:");
    expect(scrubReportUrl("not a url")).toBe("[invalid]");
    expect(scrubReportUrl(5)).toBeUndefined();
  });
});

describe("scrubCspReport", () => {
  it("scrubs a legacy report and drops the script sample and unknown keys", () => {
    const clean = JSON.stringify(
      scrubCspReport({
        "csp-report": {
          "document-uri": `https://bookings.barrels.gd/sea-salt/booking/${TOKEN}?x=1`,
          referrer: `https://bookings.barrels.gd/sea-salt/booking/${TOKEN}`,
          "blocked-uri": `https://evil.example/p/${TOKEN}?q=1`,
          "source-file": `https://bookings.barrels.gd/_next/${TOKEN}.js`,
          "violated-directive": "script-src",
          "script-sample": `secret ${TOKEN}`,
          extra: TOKEN,
        },
      })
    );
    expect(clean).not.toContain(TOKEN);
    expect(clean).toContain("violated-directive");
    expect(clean).not.toContain("script-sample");
  });

  it("scrubs a Reporting API list and ignores other report types", () => {
    const clean = scrubCspReport([
      {
        type: "csp-violation",
        url: `https://bookings.barrels.gd/a/booking/${TOKEN}`,
        body: {
          documentURL: `https://bookings.barrels.gd/a/booking/${TOKEN}`,
          blockedURL: "inline",
          sample: TOKEN,
          effectiveDirective: "script-src-elem",
        },
      },
      { type: "deprecation", body: { id: TOKEN } },
    ]);
    expect(JSON.stringify(clean)).not.toContain(TOKEN);
    expect(clean).toHaveLength(1);
  });

  it("returns null for anything else", () => {
    expect(scrubCspReport("x")).toBeNull();
    expect(scrubCspReport({})).toBeNull();
    expect(scrubCspReport([])).toBeNull();
  });
});

function post(body: string, type = "application/csp-report") {
  return new Request("https://bookings.barrels.gd/csp-report", {
    method: "POST",
    headers: { "content-type": type, "user-agent": "TestBrowser/1" },
    body,
  });
}

describe("createCspReportHandler", () => {
  const report = JSON.stringify({
    "csp-report": {
      "document-uri": `https://bookings.barrels.gd/sea-salt/booking/${TOKEN}?a=1`,
      referrer: `https://bookings.barrels.gd/sea-salt/booking/${TOKEN}`,
      "blocked-uri": "inline",
      "violated-directive": "script-src-elem",
    },
  });

  it("forwards only the scrubbed report to Sentry's security endpoint", async () => {
    const forward = vi.fn().mockResolvedValue(new Response(null));
    const handler = createCspReportHandler({
      dsn: DSN,
      environment: "production",
      forward,
    });
    const response = await handler(post(report));
    expect(response.status).toBe(204);
    expect(forward).toHaveBeenCalledOnce();
    const [url, init] = forward.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://o1.ingest.sentry.io/api/42/security/?sentry_key=publickey&sentry_environment=production"
    );
    expect(String(init.body)).not.toContain(TOKEN);
    expect(String(init.body)).toContain("/sea-salt/booking/…");
    expect(JSON.stringify(init.headers)).not.toContain(TOKEN);
  });

  it("drops what it cannot trust, and still answers 204", async () => {
    const forward = vi.fn();
    const handler = createCspReportHandler({ dsn: DSN, forward });
    for (const request of [
      post("not json"),
      post(JSON.stringify({ hello: 1 })),
      post(report, "text/plain"),
      post(`{"csp-report":{"referrer":"${"a".repeat(20_000)}"}}`),
    ]) {
      expect((await handler(request)).status).toBe(204);
    }
    expect(forward).not.toHaveBeenCalled();
  });

  it("drops reports without a Sentry DSN and survives a failed forward", async () => {
    const forward = vi.fn().mockRejectedValue(new Error("down"));
    expect(
      (await createCspReportHandler({ forward })(post(report))).status
    ).toBe(204);
    expect(forward).not.toHaveBeenCalled();
    expect(
      (await createCspReportHandler({ dsn: DSN, forward })(post(report))).status
    ).toBe(204);
  });

  it("stops reading an endless body at the byte cap, without a content-length", async () => {
    const forward = vi.fn();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode("x".repeat(4096)));
      },
    });
    const request = new Request("https://bookings.barrels.gd/csp-report", {
      method: "POST",
      headers: { "content-type": "application/csp-report" },
      body,
      duplex: "half",
    } as RequestInit);
    const response = await createCspReportHandler({ dsn: DSN, forward })(
      request
    );
    expect(response.status).toBe(204);
    expect(forward).not.toHaveBeenCalled();
    expect(pulled).toBeLessThan(10);
  });

  it("clamps free text to 300 characters and drops control characters", async () => {
    const forward = vi.fn().mockResolvedValue(new Response(null));
    const handler = createCspReportHandler({ dsn: DSN, forward });
    await handler(
      post(
        JSON.stringify({
          "csp-report": {
            "violated-directive": `script-src\n\u0000forged ${"a".repeat(1000)}`,
            "blocked-uri": "inline",
          },
        })
      )
    );
    const sent = JSON.parse(
      String((forward.mock.calls[0] as [string, RequestInit])[1].body)
    )["csp-report"]["violated-directive"] as string;
    expect(sent).toHaveLength(300);
    expect([...sent].every((char) => (char.codePointAt(0) ?? 0) >= 0x20)).toBe(
      true
    );
  });

  it("forwards at most 60 reports a minute and drops the rest", async () => {
    const forward = vi.fn().mockResolvedValue(new Response(null));
    const handler = createCspReportHandler({ dsn: DSN, forward });
    for (let i = 0; i < 80; i += 1) {
      expect((await handler(post(report))).status).toBe(204);
    }
    expect(forward).toHaveBeenCalledTimes(60);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    await handler(post(report));
    vi.useRealTimers();
    expect(forward).toHaveBeenCalledTimes(61);
  });

  it("does not count junk bodies against the cap (#3489)", async () => {
    const forward = vi.fn().mockResolvedValue(new Response(null));
    const handler = createCspReportHandler({ dsn: DSN, forward });
    for (let i = 0; i < 100; i += 1) {
      expect((await handler(post("not json"))).status).toBe(204);
      expect((await handler(post("[1,2]"))).status).toBe(204);
    }
    expect(forward).not.toHaveBeenCalled();
    await handler(post(report));
    expect(forward).toHaveBeenCalledTimes(1);
  });
});
