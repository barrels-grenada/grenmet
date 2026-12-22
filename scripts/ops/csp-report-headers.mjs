// CSP report directives for the static Cloudflare Pages sites (barrels.gd,
// Commit, Babydoll, Games; #2901). A static site has no server to receive a
// report, and a browser must not send one straight to the error service, so
// these sites name no report address until there is an intake of our own that
// scrubs reports (ADR-0037, #2348).

const CSP_LINE = /^(\s*)(Content-Security-Policy(?:-Report-Only)?): (.*)$/u;
const REPORTING_ENDPOINTS = "Reporting-Endpoints:";

/**
 * Removes `report-uri`, `report-to` and `Reporting-Endpoints` from a Pages
 * `_headers` text, so a hand-written one cannot ship in a build.
 */
export function withCspReporting(headersText) {
  const out = [];
  for (const line of headersText.split("\n")) {
    if (line.trimStart().startsWith(REPORTING_ENDPOINTS)) {
      continue;
    }
    const match = CSP_LINE.exec(line);
    if (!match) {
      out.push(line);
      continue;
    }
    const [, indent, name, value] = match;
    const parts = value.split(";").map((part) => part.trim());
    const kept = parts.filter(
      (part) =>
        !(part.startsWith("report-uri ") || part.startsWith("report-to "))
    );
    out.push(
      kept.length === parts.length
        ? line
        : `${indent}${name}: ${kept.filter(Boolean).join("; ")}`
    );
  }
  return out.join("\n");
}

/** The process environment; static-site build scripts read it through here. */
export function buildEnvironment() {
  return process.env;
}

/** `{ dsn, environment }` for `withCspReporting`, from the build variables. */
export function cspReportingFromEnv(env = buildEnvironment()) {
  return {
    dsn: env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  };
}
