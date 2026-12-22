import { withContentCollections } from "@content-collections/next";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { apiBaseUrl } from "./scripts/static-export.mjs";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
  // A static site on Cloudflare Pages (out/). Nothing here may run on a server:
  // no route handlers except the prerendered llms.txt, no server actions, no
  // cookies. Response headers live in public/_headers; scripts/pages-headers.mjs adds
  // Sentry's ingest origin to them after the build (no report address, #2348).
  output: "export",
  images: { unoptimized: true },
  // The FastAPI origin is inlined into the client bundle, so it is chosen here,
  // at build time (scripts/static-export.mjs).
  env: {
    NEXT_PUBLIC_API_URL: apiBaseUrl(process.env),
  },
  pageExtensions: ["js", "jsx", "ts", "tsx"],
};

export default withContentCollections(nextConfig).then((config) =>
  withSentryConfig(config as NextConfig, {
    org: "grenmet",
    // Comma-separated: one build uploads source maps to every environment's project.
    project: process.env.SENTRY_PROJECT
      ? process.env.SENTRY_PROJECT.split(",")
      : undefined,
    release: { name: process.env.NEXT_PUBLIC_RELEASE },
    // Source maps must not ship publicly on Pages: delete the ones the SDK
    // generated after upload (scripts/verify-static-export.mjs fails on any .map).
    sourcemaps: { deleteSourcemapsAfterUpload: true },
    silent: false,
    widenClientFileUpload: true,
    webpack: {
      treeshake: { removeDebugLogging: true },
      automaticVercelMonitors: false,
    },
  })
);
