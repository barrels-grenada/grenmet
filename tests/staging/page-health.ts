import type { BrowserContext } from "@playwright/test";

/**
 * Page health for every staging journey (owner priority: staging must catch
 * every user-visible break). The classification is pure and has no run-time
 * import, so page-health.test.mjs checks it under node. staging.ts applies it
 * as an auto fixture; see `pageHealth` there.
 *
 * A journey fails on (a) an uncaught page error, (b) a console error, (c) a
 * Content-Security-Policy violation, (d) a failed or 5xx request to our own
 * hosts (barrels.gd and every subdomain, staging included). A 4xx on our own
 * host is not flagged here unless the browser also logs it as a console error;
 * journeys that expect one (a denied admin page) assert it themselves.
 */
export type IssueKind = "page-error" | "console-error" | "csp" | "request";

export interface PageIssue {
  detail: string;
  kind: IssueKind;
  /** Set from the raw source before redaction, which can strip the host. */
  ownHost?: boolean;
  /** Where it came from: the page URL, the request URL or the script URL. */
  source: string;
}

export interface AllowlistEntry {
  /** Which kinds this entry may silence. */
  kinds: readonly IssueKind[];
  /** Tested against the raw source script or request URL only, never the message text. */
  pattern: RegExp;
  /** Why this is known third-party noise, never our own error. */
  reason: string;
}

/**
 * Known third-party noise. Small and reviewed: each entry needs a reason, and
 * none may silence an error from our own code or hosts. Never add an entry to
 * turn a real failure green; fix the site instead.
 */
export const PAGE_HEALTH_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    kinds: ["console-error"],
    pattern:
      /^https:\/\/challenges\.cloudflare\.com\/cdn-cgi\/challenge-platform\//u,
    reason:
      "Cloudflare Turnstile's own iframe logs its internal state through console.error (format strings such as '%c%d font-size:0') in headless Chrome; it is not an app error.",
  },
];

// localhost: the local journeys stack (STAGING_TARGET=local).
const OWN_HOST = /(?:(?:^|\.)barrels\.gd|^localhost)$/iu;
const CSP_TEXT =
  /content[- ]security[- ]policy|violates the following|^\[report only\]/iu;
/** A navigation or request cancelled by the page itself is not a failure. */
const ABORTED = /ERR_ABORTED|NS_BINDING_ABORTED|cancel/iu;
const MAX = 300;

export function isOwnHost(url: string): boolean {
  try {
    return OWN_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function allowed(issue: PageIssue): string | undefined {
  return PAGE_HEALTH_ALLOWLIST.find(
    (entry) =>
      entry.kinds.includes(issue.kind) && entry.pattern.test(issue.source)
  )?.reason;
}

/** Origin and path only: no query string, fragment or credentials. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return `${parsed.protocol}//[redacted]`;
  } catch {
    return url ? "[unparsed url]" : "";
  }
}

const URL_IN_TEXT = /https?:\/\/[^\s"'<>)\]]+/giu;
const SCRUBBERS: readonly RegExp[] = [
  /\b(?:Bearer|Basic)\s+[\w.~+/=-]+/giu,
  /\beyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/gu,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu,
  /\b[0-9a-f]{24,}\b/giu,
  /\b[A-Za-z0-9+/_-]{32,}={0,2}/gu,
];

/** Drops URL queries and fragments, then token-, JWT-, email- and hash-shaped strings. */
export function scrubText(text: string): string {
  let out = text.replace(URL_IN_TEXT, (match) => redactUrl(match));
  for (const pattern of SCRUBBERS) {
    out = out.replace(pattern, "[redacted]");
  }
  return out;
}

/** Allowlist runs on the raw source; what is kept is redacted. */
function keep(issue: PageIssue): PageIssue | undefined {
  if (allowed(issue)) {
    return undefined;
  }
  return {
    ...issue,
    // An unknown source counts as our own, so a skipped journey cannot hide it.
    ownHost: issue.source ? isOwnHost(issue.source) : true,
    detail: scrubText(issue.detail).slice(0, MAX),
    source: scrubText(redactUrl(issue.source)),
  };
}

/** Chrome's console line for a response with an error status. */
const LOAD_STATUS =
  /^Failed to load resource: the server responded with a status of (\d{3})\b/u;

export function classifyConsole(
  message: {
    pageUrl: string;
    text: string;
    type: string;
    url: string;
  },
  expectedStatuses: readonly number[] = []
): PageIssue | undefined {
  if (message.type !== "error") {
    return undefined;
  }
  // A journey that asserts a real 404 (or 401) expects the browser to log it.
  const status = LOAD_STATUS.exec(message.text)?.[1];
  if (status && expectedStatuses.includes(Number(status))) {
    return undefined;
  }
  const kind: IssueKind = CSP_TEXT.test(message.text) ? "csp" : "console-error";
  return keep({
    kind,
    detail: message.text,
    source: message.url || message.pageUrl,
  });
}

export function classifyPageError(message: string, pageUrl: string) {
  return keep({
    kind: "page-error",
    detail: message,
    source: pageUrl,
  });
}

export function classifyFailedRequest(request: {
  errorText: string;
  method: string;
  url: string;
}): PageIssue | undefined {
  if (!isOwnHost(request.url) || ABORTED.test(request.errorText)) {
    return undefined;
  }
  return keep({
    kind: "request",
    detail: `${request.method} failed: ${request.errorText}`,
    source: request.url,
  });
}

export function classifyResponse(response: {
  method: string;
  status: number;
  url: string;
}): PageIssue | undefined {
  if (!isOwnHost(response.url) || response.status < 500) {
    return undefined;
  }
  return keep({
    kind: "request",
    detail: `${response.method} answered ${response.status}`,
    source: response.url,
  });
}

/** Each distinct (kind, detail, source) once, in first-seen order. */
export function dedupe(issues: readonly PageIssue[]): PageIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.kind}|${issue.detail}|${issue.source}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function formatReport(issues: readonly PageIssue[]): string {
  return dedupe(issues)
    .map((issue) => `[${issue.kind}] ${issue.detail}\n    at ${issue.source}`)
    .join("\n");
}

/**
 * Listens on a whole browser context (every page, popup and worker request it
 * opens) and returns the live list of issues. Journeys that open their own
 * context call this too.
 */
export function watchContextHealth(
  context: BrowserContext,
  expectedStatuses: readonly number[] = []
): PageIssue[] {
  const issues: PageIssue[] = [];
  const add = (issue: PageIssue | undefined) => {
    if (issue) {
      issues.push(issue);
    }
  };
  context.on("console", (message) =>
    add(
      classifyConsole(
        {
          type: message.type(),
          text: message.text(),
          url: message.location().url,
          pageUrl: message.page()?.url() ?? "",
        },
        expectedStatuses
      )
    )
  );
  context.on("weberror", (webError) =>
    add(
      classifyPageError(webError.error().message, webError.page()?.url() ?? "")
    )
  );
  context.on("requestfailed", (request) =>
    add(
      classifyFailedRequest({
        url: request.url(),
        method: request.method(),
        errorText: request.failure()?.errorText ?? "",
      })
    )
  );
  context.on("response", (response) =>
    add(
      classifyResponse({
        url: response.url(),
        method: response.request().method(),
        status: response.status(),
      })
    )
  );
  return issues;
}
