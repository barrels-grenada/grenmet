import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { noStoreHeaderRules } from "./src/lib/no-store-headers";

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
  // Admin is a NONCE_APPS app: src/proxy.ts sets its CSP per request with a
  // nonce, so the helper only returns Reporting-Endpoints here. Outside
  // production it returns no headers.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "admin",
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      isProduction: process.env.NODE_ENV === "production",
    });
    return Promise.resolve([
      // A Worker bypasses Traefik, which adds these on Docker (#3366).
      {
        source: "/:path*",
        headers: [...baselineSecurityHeaders(), ...headers],
      },
      ...noStoreHeaderRules(),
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
