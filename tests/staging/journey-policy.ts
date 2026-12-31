/**
 * Routing and artifact policy for the staging journeys (#2902 review). Pure
 * functions with no Playwright import, so the guardrail test can check them
 * without a browser. playwright.config.ts applies them.
 *
 * Signed-in journeys sign in with real test accounts. Playwright traces,
 * screenshots and video capture form values (passwords, authenticator codes),
 * network bodies and page content, and the journeys job uploads its report on
 * failure in a public repository. So every spec that signs in runs in the
 * "signed-in" project, which records no artifacts. The route is decided by the
 * spec's own source, so a new signed-in spec cannot forget it.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Any destructured sign-in account, or a helper that signs in. */
const SIGNED_IN_USE =
  /\{[^}]*\b(?:account|adminAccount)\b[^}]*\}|\b(?:signInWithPassword|openAdminConsole|openPasswordSignIn)\(|STAGING_[A-Z_]*(?:PASSWORD|TOTP)/u;

/** True when a spec's source signs in with a test account. */
export function usesSignedInFixture(source: string): boolean {
  return SIGNED_IN_USE.test(source);
}

/**
 * One matcher per spec that signs in, from the specs' own source. Playwright's
 * testMatch and testIgnore take only names and patterns, so the config builds
 * these at load time and hands them to both the desktop and signed-in projects.
 */
export function signedInSpecMatchers(
  specs: readonly { name: string; source: string }[]
): RegExp[] {
  return specs
    .filter((spec) => usesSignedInFixture(spec.source))
    .map(
      (spec) =>
        new RegExp(
          `(?:^|[\\\\/])${spec.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`,
          "u"
        )
    );
}

/** The signed-in project records no trace, screenshot or video. */
export const SIGNED_IN_ARTIFACTS = {
  trace: "off",
  screenshot: "off",
  video: "off",
} as const;

/** A host name only: letters, digits, hyphens and dots, ending in the staging domain. */
const STAGING_DOMAIN_PATTERN = /^(?:[a-z0-9-]+\.)*staging\.barrels\.gd$/u;

/**
 * The journeys only ever run against staging. A STAGING_DOMAIN outside
 * staging.barrels.gd (or a subdomain of it) is refused before any test runs.
 */
export function isStagingDomain(domain: string): boolean {
  return STAGING_DOMAIN_PATTERN.test(domain);
}

/**
 * Allowlist for what a signed-in spec may assert (#3535, the #4537 review).
 * A failed Playwright matcher prints what it compared, and signed-in pages
 * show real staff names and emails in a public CI log. These matchers print
 * only a locator the spec wrote, a count or a boolean:
 */
export const SAFE_MATCHERS: ReadonlySet<string> = new Set([
  "toBe", // only with true, false or a number: see unsafeAssertions
  "toBeDisabled",
  "toBeEnabled",
  "toBeGreaterThan",
  "toBeHidden",
  "toBeLessThan",
  "toBeVisible",
  "toHaveCount",
]);

const MATCHER =
  /\.(to(?:Be|Have|Equal|StrictEqual|Match|Contain|Throw|Pass|Satisfy)\w*)\s*\(/gu;
const EXPECT_SOFT = /\bexpect\.soft\b/u;
const TO_BE_LITERAL = /^\.toBe\(\s*(?:true|false|-?\d[\d_]*)\s*[,)]/u;

/**
 * What in a spec's source could print page content when it fails: any matcher
 * outside SAFE_MATCHERS, `toBe` with anything but a boolean or a number, and
 * `expect.soft` (soft failures are collected and printed together). Empty
 * when the source is safe.
 */
export function unsafeAssertions(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(MATCHER)) {
    const name = match[1] ?? "";
    if (!SAFE_MATCHERS.has(name)) {
      found.push(name);
    } else if (
      name === "toBe" &&
      !TO_BE_LITERAL.test(source.slice(match.index))
    ) {
      found.push("toBe(non-literal)");
    }
  }
  if (EXPECT_SOFT.test(source)) {
    found.push("expect.soft");
  }
  found.push(...unsafeMessages(source));
  return found;
}

/** A quoted string, or a template literal with no `${}`: text fixed at write time. */
const LITERAL = /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`$\\]*`)$/u;
const ERROR_CALL = /(?:\bnew\s+\w*Error|(?<![.\w])Error)\(/gu;
const PROMISE_REJECT = /\bPromise\.reject\(/gu;
const CHECKED_CALL =
  /(?<![.\w])(?<!function )(?:expect|expectNone)(?:\s*\.poll)?\(/gu;
const MESSAGE_PROPERTY = /\bmessage:\s*/u;
/** The only allowed form: this comment alone on the line directly above the call. */
const REDACTED_MARK = /^\s*\/\/ guard-allow-redacted\s*$/u;

/** The index of the quote that closes the string opened at `open`. */
function closingQuote(source: string, open: number): number {
  const quote = source[open];
  for (let i = open + 1; i < source.length; i += 1) {
    if (source[i] === "\\") {
      i += 1;
    } else if (source[i] === quote) {
      return i;
    }
  }
  return source.length;
}

/** Top-level pieces of the text from `from` on, split at commas, until the bracket that closes it. */
function splitTopLevel(source: string, from: number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < source.length; i += 1) {
    const char = source[i] ?? "";
    if (char === '"' || char === "'" || char === "`") {
      i = closingQuote(source, i);
    } else if ("([{".includes(char)) {
      depth += 1;
    } else if (")]}".includes(char)) {
      if (depth === 0) {
        parts.push(source.slice(start, i).trim());
        return parts;
      }
      depth -= 1;
    } else if (char === "," && depth === 0) {
      parts.push(source.slice(start, i).trim());
      start = i + 1;
    }
  }
  return parts;
}

function marked(source: string, index: number): boolean {
  const lineStart = source.lastIndexOf("\n", index - 1) + 1;
  if (lineStart === 0) {
    return false;
  }
  const above = source.slice(
    source.lastIndexOf("\n", lineStart - 2) + 1,
    lineStart - 1
  );
  return REDACTED_MARK.test(above);
}

/** The message a matcher prints: the second argument, or `message` in an options object. */
function messageOf(argument: string): string | undefined {
  if (!argument.startsWith("{")) {
    return argument;
  }
  const at = MESSAGE_PROPERTY.exec(argument);
  if (!at) {
    return undefined;
  }
  return splitTopLevel(argument, 1 + at.index + at[0].length - 1)[0];
}

/**
 * Messages a failure prints must be text fixed at write time: the second
 * argument of `expect(value, message)`, a `message:` option and the text of
 * `throw new Error(...)` are string literals, never a variable, a
 * concatenation or a template with `${}` (a value in them is page content in
 * the log). A message that is redacted by design carries a
 * `guard-allow-redacted` comment within 200 characters before it.
 */
export function unsafeMessages(source: string): string[] {
  return [...unsafeExpectMessages(source), ...unsafeThrowMessages(source)];
}

function unsafeExpectMessages(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(CHECKED_CALL)) {
    const message = splitTopLevel(source, match.index + match[0].length)[1];
    const text = message === undefined ? undefined : messageOf(message);
    if (
      text !== undefined &&
      !(LITERAL.test(text) || marked(source, match.index))
    ) {
      found.push("expect(non-literal message)");
    }
  }
  return found;
}

function unsafeThrowMessages(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(ERROR_CALL)) {
    const text = splitTopLevel(source, match.index + match[0].length)[0];
    if (
      text !== undefined &&
      !(LITERAL.test(text) || marked(source, match.index))
    ) {
      found.push("error(non-literal)");
    }
  }
  for (const match of source.matchAll(PROMISE_REJECT)) {
    const text = splitTopLevel(source, match.index + match[0].length)[0];
    if (
      text !== undefined &&
      !(
        LITERAL.test(text) ||
        text.startsWith("new ") ||
        marked(source, match.index)
      )
    ) {
      found.push("Promise.reject(non-literal)");
    }
  }
  return found;
}

// The config's own grepInvert pattern, the one mention that tags nothing.
const QUARANTINE_PATTERN = String.raw`@quarantine-issue-\d+-until-\d{4}-\d{2}-\d{2}`;
// What the scan looks for, cut from that pattern: written out on its own it
// would be a malformed tag to the browser-test rules, and would match this file.
const QUARANTINE_MENTION = QUARANTINE_PATTERN.slice(
  0,
  QUARANTINE_PATTERN.indexOf("-")
);
const SOURCE_FILE = /\.(?:ts|mts|js|mjs)$/u;
const JOURNEY_DIRS = ["tests/kit", "tests/staging"];

/**
 * The journey sources under `root` that mention a quarantine tag. grepInvert
 * leaves quarantined tests out before any reporter sees them, and a tag can sit
 * in a helper or on a describe, so which journeys went cannot be named. Any
 * mention therefore counts, and readiness never accepts it.
 */
export function quarantinedSources(root: string): string[] {
  return JOURNEY_DIRS.filter((dir) => existsSync(join(root, dir))).flatMap(
    (dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((name) => SOURCE_FILE.test(name))
        .filter((name) =>
          readFileSync(join(root, dir, name), "utf8")
            .replaceAll(QUARANTINE_PATTERN, "")
            .includes(QUARANTINE_MENTION)
        )
        .map((name) => `${dir}/${name}`)
        .sort()
  );
}
