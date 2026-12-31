import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { plannedRewrites } from "./src/lib/planned-routes";
import { routeMoveRedirects } from "./src/lib/route-moves";
import { WARNING_PAGE_CACHE_CONTROL } from "./src/lib/storm-cache";

// CSP is enforced, with a Report-Only copy (ENFORCED_APPS, docs/security.md). Outside
// production the helper returns no headers, so the rule is left out.
const CSP_HEADERS = contentSecurityPolicyHeaders({
  app: "gms",
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  isProduction: process.env.NODE_ENV === "production",
});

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
  // Bold sky IA: old section roots redirect to their new homes.
  redirects: async () => routeMoveRedirects(),
  // Planned placeholder pages live under an internal prefix so unknown URLs
  // match no page and get the server-rendered 404 (src/lib/planned-routes.ts).
  rewrites: async () => plannedRewrites(),
  // Storm mode: no kept copy of a warning page, not even in the browser.
  headers: async () => [
    // Traefik adds these four on Docker; a Worker has no Traefik (#3366, #3370).
    // Static assets get them from public/_headers instead.
    { source: "/:path*", headers: baselineSecurityHeaders() },
    {
      source: "/alerts/:path*",
      headers: [{ key: "Cache-Control", value: WARNING_PAGE_CACHE_CONTROL }],
    },
    // Only the email result is private. The sign-up page stays in search.
    {
      source: "/alerts/get-alerts",
      has: [{ type: "query", key: "result" }],
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    },
    // Draft previews (signed CMS links) are never cached or indexed.
    {
      source: "/preview",
      headers: [
        { key: "Cache-Control", value: "no-store" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ],
    },
    ...(CSP_HEADERS.length > 0
      ? [{ source: "/:path*", headers: CSP_HEADERS }]
      : []),
  ],
  images: {
    // The Workers build has no image transformation (no Images binding, no
    // cost); thumbnails load at their stored size. Docker keeps the optimiser.
    unoptimized: process.env.BARRELS_WORKERS_BUILD === "1",
    remotePatterns: [
      { hostname: "images.unsplash.com" },
      // Production CMS media; matches src/lib/cms-images.ts. The staging CMS
      // sits behind Cloudflare Access, so the server-side optimiser would not get through
      // there; staging pictures load directly.
      {
        protocol: "https",
        hostname: "cms.barrels.gd",
        pathname: "/api/media/file/**",
      },
    ],
    // Resized copies are kept for at least a day.
    minimumCacheTTL: 86_400,
  },
  ...(process.env.NODE_ENV === "production" && {
    outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  }),
};

export default withSentryConfig(nextConfig, {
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
