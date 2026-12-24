import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // READ_SIGN_BODY_LIMIT_BYTES in src/lib/body-limit.ts, for the two upload
    // pages. src/proxy.ts and the Worker keep every other page at 2 MiB; without
    // the Worker a body that states no length is held only to this limit.
    serverActions: { bodySizeLimit: "9mb" },
  },
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  reactCompiler: true,
  // The CSP is set and enforced per request by src/proxy.ts (nonce,
  // docs/security.md). The first rule sends the baseline
  // security headers on pages; the second keeps only the Reporting-Endpoints header; outside production the helper returns none,
  // and Next rejects an empty rule.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "hr",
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
