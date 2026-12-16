import { fileURLToPath } from "node:url";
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
  headers() {
    return Promise.resolve([
      { source: "/:path*", headers: baselineSecurityHeaders() },
    ]);
  },
};

export default nextConfig;
