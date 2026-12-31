import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  // A plain static site: no server, hosted on Cloudflare Pages (out/).
  output: "export",
  images: { unoptimized: true },
  outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  reactCompiler: true,
};

export default nextConfig;
