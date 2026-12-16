import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Link hrefs are checked against the app's routes at build time.
  typedRoutes: true,
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  reactCompiler: true,
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  // The CSP is set per request by src/proxy.ts (nonce, Report-Only until a
  // clean report window, docs/security.md). The second rule keeps only the
  // Reporting-Endpoints header; outside production the helper returns none,
  // and Next rejects an empty rule.
  headers() {
    const headers = contentSecurityPolicyHeaders({
      app: "ops",
      isProduction: process.env.NODE_ENV === "production",
    });
    return Promise.resolve([
      { source: "/:path*", headers: baselineSecurityHeaders() },
      ...(headers.length > 0 ? [{ source: "/:path*", headers }] : []),
    ]);
  },
};

export default nextConfig;
