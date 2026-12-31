import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  // The CSP is set per request by src/proxy.ts (nonce, Report-Only until a
  // clean report window, docs/security.md). The second rule keeps only the
  // Reporting-Endpoints header; outside production the helper returns none,
  // and Next rejects an empty rule.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "gmsdash",
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      isProduction: process.env.NODE_ENV === "production",
    });
    return Promise.resolve([
      // Traefik adds these four on Docker; a Worker has no Traefik (#3366).
      // Static assets get them from public/_headers instead.
      { source: "/:path*", headers: baselineSecurityHeaders() },
      ...(headers.length > 0 ? [{ source: "/:path*", headers }] : []),
    ]);
  },
};

// Skip the Sentry build plugin when Sentry isn't in play (local dev without a
// DSN) — it wraps every compile otherwise. CI and DSN-configured runs keep it.
const sentryEnabled = Boolean(
  process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.CI
);

export default sentryEnabled
  ? withSentryConfig(nextConfig, {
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
    })
  : nextConfig;
