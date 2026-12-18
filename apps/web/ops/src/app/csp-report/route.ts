import { createCspReportHandler } from "@barrelsgd/ui/lib/csp-report";

/**
 * Same-origin CSP report intake: strips addresses to origin plus a path
 * template (ADR-0037, #3462). Public: a browser posts it without a session.
 * Ops has no Sentry yet, so reports are dropped after sanitising.
 */
export const POST = createCspReportHandler({});
