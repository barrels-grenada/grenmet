import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { sentryBuildEnv } from "./scripts/sentry-build-env.mjs";

const sentryEnv = sentryBuildEnv(process.env);

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  // A plain static site on Cloudflare Pages (out/). Nothing here may depend on
  // the request date: "today" is worked out in the browser (src/lib/browser-today.ts).
  // Redirects and response headers live in public/_redirects and public/_headers
  // (scripts/pages-headers.mjs adds Sentry's ingest origin after the build).
  output: "export",
  // Which site and version an error came from (scripts/sentry-build-env.mjs).
  env: sentryEnv,
  images: { unoptimized: true },
  reactCompiler: true,
};

export default withSentryConfig(nextConfig, {
  org: "grenmet",
  // This independently hosted product must use its own Sentry configuration.
  project: process.env.SENTRY_PROJECT,
  release: { name: sentryEnv.NEXT_PUBLIC_RELEASE },
  silent: false,
  widenClientFileUpload: true,

  webpack: {
    treeshake: { removeDebugLogging: true },
    automaticVercelMonitors: false,
  },
});
