import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { withContentCollections } from "@content-collections/next";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { HR_DOCUMENT_PROXY_BODY_LIMIT_BYTES } from "./src/lib/hr-document-limits";

const SVG_REGEX = /\.svg$/u;

const nextConfig: NextConfig = {
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
  output: "standalone",
  // With a proxy.ts, Next copies each request body before any route runs and
  // stops at proxyClientMaxBodySize (default 10 MB): a larger upload reaches the
  // /api route cut short, with only a console warning (#2351). HR documents may
  // be 25 MB (apps/api/fastapi/src/hr/documents/service.py), so copy up to that
  // plus multipart framing. The route handler bounds the body itself.
  experimental: { proxyClientMaxBodySize: HR_DOCUMENT_PROXY_BODY_LIMIT_BYTES },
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
