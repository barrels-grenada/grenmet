import path from "node:path";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { withPayload } from "@payloadcms/next/withPayload";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const config: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  output: "standalone",
  reactCompiler: true,
  experimental: {
    agentUpgrade: false,
    // One styled 404 for every unmatched URL. The CMS has two root layouts
    // (sign-in, and the Payload editor), so a single layout cannot host it.
    globalNotFound: true,
  },
  outputFileTracingRoot: path.join(import.meta.dirname, "../../.."),
  // CSP is Report-Only until a clean report window (docs/security.md). Outside
  // production the helper returns no headers, and Next rejects an empty rule.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "cms",
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      isProduction: process.env.NODE_ENV === "production",
    });
    return Promise.resolve(
      headers.length > 0 ? [{ source: "/:path*", headers }] : []
    );
  },
};
export default withSentryConfig(withPayload(config), {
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
