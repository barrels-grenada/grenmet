import { createCspReportHandler } from "@barrelsgd/ui/lib/csp-report";
import { env } from "@/lib/env";

/**
 * Same-origin CSP report intake: strips addresses to origin plus a path
 * template (ADR-0037, #3462). Public: a browser posts it without a session.
 * Without a Sentry DSN the reports are dropped after sanitising.
 */
export const POST = createCspReportHandler({
  dsn: env.NEXT_PUBLIC_SENTRY_DSN,
  environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
});
