import { createCspReportHandler } from "@barrelsgd/ui/lib/csp-report";
import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";

/**
 * Same-origin CSP report intake: strips addresses to origin plus a path
 * template, then forwards to Sentry (ADR-0037). Public: a browser posts it
 * without a session.
 */
export const POST = createCspReportHandler({
  dsn: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
  environment: readPublicEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT"),
});
