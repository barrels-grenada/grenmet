import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Static export for Cloudflare Pages: `next build` writes the site to out/.
  output: "export",
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  poweredByHeader: false,
  reactCompiler: true,
};

export default nextConfig;
