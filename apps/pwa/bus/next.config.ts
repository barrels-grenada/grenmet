import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Static export: the app is files only; every server answer comes from FastAPI.
  output: "export",
  typedRoutes: true,
  poweredByHeader: false,
  reactCompiler: true,
};

export default nextConfig;
