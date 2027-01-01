import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { PROXY_BODY_LIMIT_BYTES } from "./src/lib/proxy-body-limit";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
  output: "standalone",
  // With a proxy.ts, Next buffers each request body in memory (default 10 MB)
  // before any route handler runs, so the handlers' 64 KB cap (MAX_BODY_BYTES in
  // src/lib/inputs.ts) alone would not bound memory (#4148). Buffer one KB more
  // than the cap. When the limit is hit Next drops the chunk that crosses it, so
  // a chunked request over the cap with no Content-Length can reach the handler
  // cut short instead of getting a 413 (memory stays bounded; not a security
  // issue). A request with a Content-Length over the cap still gets the 413.
  experimental: {
    agentUpgrade: false,
    proxyClientMaxBodySize: PROXY_BODY_LIMIT_BYTES,
  },
  outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  // The CSP is set and enforced per request by src/proxy.ts (nonce,
  // docs/security.md). The second rule keeps only the
  // Reporting-Endpoints header; outside production the helper returns none,
  // and Next rejects an empty rule.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "ops",
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      isProduction: process.env.NODE_ENV === "production",
    });
    return Promise.resolve([
      { source: "/:path*", headers: baselineSecurityHeaders() },
      ...(headers.length > 0 ? [{ source: "/:path*", headers }] : []),
    ]);
  },
};

export default withSentryConfig(nextConfig, {
  org: "grenmet",
  // Comma-separated: one build uploads source maps to every environment's project.
  project: process.env.SENTRY_PROJECT
    ? process.env.SENTRY_PROJECT.split(",")
    : undefined,
  release: { name: process.env.NEXT_PUBLIC_RELEASE },
  silent: false,
  widenClientFileUpload: true,

  webpack: {
    treeshake: { removeDebugLogging: true },
    automaticVercelMonitors: false,
  },
});
