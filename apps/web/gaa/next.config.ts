import { withContentCollections } from "@content-collections/next";
import type { NextConfig } from "next";
import { writeCmsNews } from "./scripts/cms-content.mjs";
import { parseEnv } from "./src/env";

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
  // Next also loads this config during export. The build ID hook runs once
  // before compilation, after Content Collections and environment loading.
  async generateBuildId() {
    await writeCmsNews(process.cwd(), parseEnv(process.env));
    return null; // Keep Next's default build ID.
  },
};

export default withContentCollections(nextConfig);
