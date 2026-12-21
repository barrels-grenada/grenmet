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
  return found;
}
