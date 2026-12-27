import { withContentCollections } from "@content-collections/next";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Static export for Cloudflare Pages: `next build` writes the site to out/.
  output: "export",
  // No image server on a static host: the files in public/images are already sized.
  images: { unoptimized: true },
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
};

export default withContentCollections(nextConfig);
