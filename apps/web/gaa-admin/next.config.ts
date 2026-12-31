import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withContentCollections } from "@content-collections/next";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { PROXY_BODY_LIMIT_BYTES } from "./src/lib/proxy-body-limit";

const SVG_REGEX = /\.svg$/u;

const nextConfig: NextConfig = {
  // Next.js must not write to AGENTS.md (scripts/guardrails/next-agent-settings.test.mjs).
  agentRules: false,
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
  output: "standalone",
  // Next copies each request body for src/proxy.ts before the proxy runs, up to
  // this limit (default 10 MB). /api is outside the proxy, and the largest body
  // the proxy still sees is a Server Action (1 MB default), so 2 MB covers it.
  experimental: {
    agentUpgrade: false,
    proxyClientMaxBodySize: PROXY_BODY_LIMIT_BYTES,
  },
  ...(process.env.NODE_ENV === "production" && {
    outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  }),
  // HSTS, nosniff, X-Frame-Options and Referrer-Policy: Traefik sends them on
  // Docker, a Worker has no Traefik (#3366); static files get them from
  // public/_headers. The CSP is set per request by src/proxy.ts (nonce,
  // Report-Only until a clean report window, docs/security.md); this rule keeps
  // only the Reporting-Endpoints header.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "gaa-admin",
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      isProduction: process.env.NODE_ENV === "production",
    });
    return Promise.resolve([
      {
        source: "/:path*",
        headers: [...baselineSecurityHeaders(), ...headers],
      },
    ]);
  },
  webpack(config) {
    config.module.rules.push({
      test: SVG_REGEX,
      use: ["@svgr/webpack"],
    });
    return config;
  },

  turbopack: {
    rules: {
      "*.svg": {
        loaders: ["@svgr/webpack"],
        as: "*.js",
      },
    },
  },
};

// Skip the Sentry build plugin when Sentry isn't in play (local dev without a
// DSN) — it wraps every compile otherwise. CI and DSN-configured runs keep it.
const sentryEnabled = Boolean(
  process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.CI
);

const withSentry = (config: NextConfig) =>
  sentryEnabled
    ? withSentryConfig(config, {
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
    : config;

// Compiles src/content/docs (the staff documentation) into .content-collections.
export default withContentCollections(nextConfig).then(withSentry);
