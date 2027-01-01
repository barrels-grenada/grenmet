/**
 * The words the staging journeys look for, in one place (#1634).
 *
 * A journey that waits for a heading or a button the app no longer shows goes
 * red on staging hours after the pull request that renamed it. Each entry here
 * ties a pattern (or a plain string) a journey uses to the app source file
 * that writes the text, and tests/staging/app-words.test.mjs checks the tie on
 * every pull request:
 *
 *   - `sources`: the file and the exact text as it stands there. White space
 *     and line breaks do not matter, comments in the file do not count, and the
 *     text must stand exactly once in the file, so a change to it is noticed.
 *     A pattern that ends with `$` is tied to a text that includes what ends it
 *     in the source (a quote, a backtick, `<` or `{`), so a longer label fails.
 *     Text the app builds from parts is written as the source has it, for
 *     example `Sign in to ${appLabel}`.
 *   - `shown`: only where the page shows something that differs from the tied
 *     text (built from parts); the pattern must match each example. Without
 *     it, the pattern must match the words inside the tied text.
 *
 * The journeys that use an entry are found by the constant's name: there is no
 * list of journeys to keep. A pull request that changes one of these texts
 * changes it here as well. A journey never defines a word of its own: it
 * imports it from here.
 *
 * Plain TypeScript with no import, so node can load it in the test.
 */

export interface AppWordSource {
  /** Repository-relative path of the app source file. */
  file: string;
  /** The text as written in that file. */
  text: string;
}

export interface AppWord {
  /** The exported constant; the journeys that use it are found by this name. */
  name: string;
  pattern: RegExp | string;
  /** Examples of what is shown, where it differs from the tied text. */
  shown?: string[];
  sources: AppWordSource[];
}

// Sign in and sign out (apps/web/auth, apps/web/account).
export const MORE_WAYS = /more ways to sign in/iu;
export const WITH_PASSWORD = /sign in with a password/iu;
export const PASSWORD_HEADING = /^sign in to /iu;
export const EMAIL = /email/iu;
export const PASSWORD = /password/iu;
export const SIGN_IN_BUTTON = /^sign in$/iu;
export const AGREE_BUTTON = /^agree$/iu;
export const AUTHENTICATOR_CODE = /^authenticator code$/iu;
export const VERIFY_AND_SIGN_IN = /^verify and sign in$/iu;
export const CONTINUE = /^continue$/iu;
export const SIGN_IN_PREFIX = /^sign in/iu;
export const SIGN_IN_OR_CREATE = /^sign in or create an account/iu;
export const HR_SIGN_IN = /^sign in or create an account for barrels hr$/iu;
export const NOBODY_SIGNED_IN = /^you.re signed out$/iu;
export const ACCOUNT_MENU = /^account menu for /iu;
export const SIGN_OUT_ITEM = /^sign out$/iu;

// The error page a failing page shows: the account, admin and gmsdash route
// pages say "Something went wrong"; the GMS portal's own route page says
// "This page could not be loaded" and its global page "Something went wrong";
// the warning desk has its own.
export const ERROR_BOUNDARY = /something went wrong/iu;
export const PORTAL_ERROR =
  /something went wrong|this page could not be loaded/iu;
export const DESK_ERROR = /this desk page failed/iu;

// Account center (apps/web/account).
export const PERSONAL_INFO = /^personal info$/iu;
export const DETAILS = /^details$/iu;
export const EDIT_NAME = /^(?:edit name|add your name)$/iu;
export const SECURITY = /^security$/iu;
export const TWO_STEP = /^two-step verification$/iu;
export const SIGN_IN_METHODS = /^sign-in methods$/iu;
export const PASSWORD_ACTION = /^(?:change|add a password)$/iu;

// Public weather site (apps/web/gms).
export const WEATHER_TITLE = /weather/iu;
export const BRAND_LINE = /your spice weather/iu;
export const ALERTS_TITLE = /alerts/iu;
export const ISSUED_TITLE = /issued forecasts/iu;
export const NOT_FOUND = /page not found/iu;

// GMS Pro (apps/web/gmsdash).
export const DASHBOARD_HEADING = /^gms pro$/iu;
/** The home of a member whose organisation has GMS Pro. */
export const PRO_HEADING = /^overview$/iu;
export const PRO_WARNINGS_FAILED = /warnings could not be loaded/iu;
export const PRO_WARNINGS_EMPTY = /no public gms warnings are in effect\./iu;
export const PRO_ORGANISATIONS = /^your organisations$/iu;
export const WARNINGS_HEADING = /^warnings$/iu;
export const WARNINGS_UNAVAILABLE = /warnings unavailable/iu;
export const RAW_GUIDANCE_NOTE = /raw model guidance/iu;
export const ACCESS_EXPLAINED = /^how access works$/iu;
export const METEOGRAM_HEADING = /^meteogram$/iu;

// Admin console (apps/web/admin).
export const OVERVIEW = /^overview$/iu;
export const AUDIT_HEADING = /^audit log$/iu;
export const PEOPLE_HEADING = /^people$/iu;
export const SUPERUSERS = /superusers/iu;
export const INVITE = /send invitation/iu;

// GMS portal (apps/web/gaa-admin).
export const FORECASTS_HEADING = /^forecasts$/iu;

// CAP warning desk and public hub (apps/web/cap).
export const BOARD_HEADING = /^warning board$/iu;
export const NEW_WARNING = /^new warning$/iu;
export const EXERCISE_NOTICE =
  /status: exercise\. this is not a live warning/iu;
export const HUB_TITLE = /grenada weather alerts/iu;

// The warning cycle on the desk (apps/web/cap/src/components/desk).
export const VALIDATION_PASSED = "Validation passed.";
export const APPROVE_AND_PUBLISH_BUTTON = "Approve and publish";
export const PRACTICE_NOTICE = "Practice: nobody is notified";
export const CONFIRM_PUBLISH_BUTTON = "Publish practice warning";
export const PUBLISHED_MESSAGE = "Published.";
export const REVIEW_PENDING = "Self-approved — review pending";
export const CANCEL_ALERT_BUTTON = "Cancel alert";
export const CANCEL_REASON = "Cancellation reason";
export const CONFIRM_CANCEL_BUTTON = "Confirm cancellation";
export const CANCELLED_MESSAGE = "Cancelled. A CAP Cancel message";

// Headings of the other sites (tests/staging/sites.ts).
export const DOCS_HOME = /barrels documentation/iu;
export const DOCS_SEARCH = /search the documentation/iu;
export const SIGN_IN_NOT_FINISHED = /^sign-in did not finish$/iu;
export const MBIA_HOME = /flying out or flying in/iu;
export const MBIA_CONTACT = /contact us/iu;
export const SIGNAL_HOME = /daily signal|the latest from signal/iu;
export const SIGNAL_ABOUT = /from grenada\. for curious minds/iu;

// Phone apps (apps/pwa). The kit names the menu after the app
// (packages/pwa-kit/src/components/app-bar.tsx).
export const SALESBUS_MENU = "Salesbus";
export const SHOPKEEPER_MENU = "Shop Keeper";
export const OTHER_AMOUNT = /^other amount\b/iu;
// "Charge" beside the basket on a wide screen, "Charge $1.00" on a phone.
export const CHARGE = /^charge\b/iu;

// A template-literal hole as the app source writes it: `${name}`.
const hole = (name: string): string => `\${${name}}`;
const at = (file: string, text: string): AppWordSource => ({ file, text });

const AUTH_PAGE = "apps/web/auth/src/app/page.tsx";
const AUTH_SIGNED_OUT = "apps/web/auth/src/app/signed-out/page.tsx";
const AUTH_SIGN_IN_FORM = "apps/web/auth/src/components/SignInForm.tsx";
const AUTH_EMAIL_FORM = "apps/web/auth/src/components/EmailCodeForm.tsx";
const AUTH_OPTIONS = "apps/web/auth/src/components/sign-in-options.tsx";
const AVATAR_MENU = "packages/ui/src/components/account-menu.tsx";
const ACCOUNT_PROFILE = "apps/web/account/src/app/profile/page.tsx";
const ACCOUNT_SECURITY = "apps/web/account/src/app/security/page.tsx";
const SKY_HERO = "apps/web/gms/src/components/home/sky-hero.tsx";
const GMSDASH_HOME = "apps/web/gmsdash/src/app/(site)/page.tsx";
const BASIC_HOME = "apps/web/gmsdash/src/components/basic-home.tsx";
const PRO_WARNINGS = "apps/web/gmsdash/src/components/warnings-panel.tsx";
const PRO_OVERVIEW = "apps/web/gmsdash/src/components/overview.tsx";
const ADMIN_HOME = "apps/web/admin/src/app/(console)";
const CAP_DESK = "apps/web/cap/src/app/desk/page.tsx";
const CAP_ACTIONS = "apps/web/cap/src/components/desk/alert-actions.tsx";
const CAP_CHECK = "apps/web/cap/src/components/desk/alert-check.tsx";
const CAP_DIALOG = "apps/web/cap/src/components/desk/publish-dialog.tsx";
const CAP_BADGES = "apps/web/cap/src/components/desk/alert-badges.tsx";
const CAP_STEPS = "apps/web/cap/src/lib/desk/publish-steps.ts";
const SIGNAL_FRONT = "apps/web/signal/src/app/page.tsx";

const ORG_TEMPLATE = `\`Sign in or create an account for ${hole("label")}\``;

export const APP_WORDS: AppWord[] = [
  {
    name: "MORE_WAYS",
    pattern: MORE_WAYS,
    sources: [at(AUTH_OPTIONS, "More ways to sign in")],
  },
  {
    name: "WITH_PASSWORD",
    pattern: WITH_PASSWORD,
    sources: [at(AUTH_OPTIONS, "Sign in with a password")],
  },
  {
    name: "PASSWORD_HEADING",
    pattern: PASSWORD_HEADING,
    sources: [
      at(
        AUTH_PAGE,
        `\`Sign in to ${hole("appLabel")}\` : "Sign in to your account"`
      ),
    ],
  },
  {
    name: "EMAIL",
    pattern: EMAIL,
    sources: [at(AUTH_EMAIL_FORM, "Email address </label>")],
  },
  {
    name: "PASSWORD",
    pattern: PASSWORD,
    sources: [at(AUTH_SIGN_IN_FORM, 'label="Password"')],
  },
  {
    name: "SIGN_IN_BUTTON",
    pattern: SIGN_IN_BUTTON,
    sources: [at(AUTH_SIGN_IN_FORM, '"Verify and sign in" : "Sign in"')],
  },
  {
    name: "AGREE_BUTTON",
    pattern: AGREE_BUTTON,
    sources: [
      at("apps/web/auth/src/app/agree/page.tsx", 'type="submit"> Agree <'),
    ],
  },
  {
    name: "AUTHENTICATOR_CODE",
    pattern: AUTHENTICATOR_CODE,
    sources: [at(AUTH_SIGN_IN_FORM, 'label="Authenticator code"')],
  },
  {
    name: "VERIFY_AND_SIGN_IN",
    pattern: VERIFY_AND_SIGN_IN,
    sources: [at(AUTH_SIGN_IN_FORM, '"Verify and sign in" : "Sign in"')],
  },
  {
    name: "CONTINUE",
    pattern: CONTINUE,
    sources: [at(AUTH_EMAIL_FORM, ': "Continue"')],
  },
  {
    // A signed-out visitor sent from a protected page gets "Sign in or create
    // an account"; the password screen says "Sign in to ...".
    name: "SIGN_IN_PREFIX",
    pattern: SIGN_IN_PREFIX,
    sources: [
      at(AUTH_PAGE, 'return "Sign in or create an account";'),
      // The account app is named "Barrels account", so a return from it gets this one.
      at(AUTH_PAGE, 'return "Sign in or create a Barrels account";'),
    ],
  },
  {
    name: "SIGN_IN_OR_CREATE",
    pattern: SIGN_IN_OR_CREATE,
    sources: [at(AUTH_PAGE, ORG_TEMPLATE)],
  },
  {
    // The label comes from the app registry in the API.
    name: "HR_SIGN_IN",
    pattern: HR_SIGN_IN,
    sources: [
      at(AUTH_PAGE, ORG_TEMPLATE),
      at("apps/api/fastapi/src/auth/apps.py", 'label="Barrels HR"'),
    ],
    shown: ["Sign in or create an account for Barrels HR"],
  },
  {
    name: "NOBODY_SIGNED_IN",
    pattern: NOBODY_SIGNED_IN,
    sources: [
      at(
        AUTH_SIGNED_OUT,
        `title={known ? \`You signed out of ${hole("left")}\` : "You're signed out"`
      ),
    ],
  },
  {
    name: "ACCOUNT_MENU",
    pattern: ACCOUNT_MENU,
    sources: [at(AVATAR_MENU, `\`Account menu for ${hole("spoken")}\``)],
  },
  {
    name: "SIGN_OUT_ITEM",
    pattern: SIGN_OUT_ITEM,
    sources: [at(AVATAR_MENU, '<LogOut aria-hidden="true" /> Sign out <')],
  },
  {
    name: "ERROR_BOUNDARY",
    pattern: ERROR_BOUNDARY,
    sources: [
      at("apps/web/account/src/app/error.tsx", "Something went wrong."),
      at(
        "apps/web/admin/src/components/route-error-content.tsx",
        "Something went wrong."
      ),
      at("apps/web/gmsdash/src/app/error.tsx", "Something went wrong."),
    ],
  },
  {
    name: "PORTAL_ERROR",
    pattern: PORTAL_ERROR,
    sources: [
      at(
        "apps/web/gaa-admin/src/app/(admin)/error.tsx",
        "This page could not be loaded<"
      ),
      at(
        "apps/web/gaa-admin/src/app/global-error.tsx",
        "<h2>Something went wrong</h2>"
      ),
    ],
  },
  {
    name: "DESK_ERROR",
    pattern: DESK_ERROR,
    sources: [
      at("apps/web/cap/src/app/desk/error.tsx", "This desk page failed"),
    ],
  },
  {
    name: "PERSONAL_INFO",
    pattern: PERSONAL_INFO,
    sources: [at(ACCOUNT_PROFILE, 'title="Personal info"')],
  },
  {
    name: "DETAILS",
    pattern: DETAILS,
    sources: [at(ACCOUNT_PROFILE, 'title="Details"')],
  },
  {
    name: "EDIT_NAME",
    pattern: EDIT_NAME,
    sources: [at(ACCOUNT_PROFILE, '"Add your name" : "Edit name"')],
  },
  {
    name: "SECURITY",
    pattern: SECURITY,
    sources: [at(ACCOUNT_SECURITY, 'title="Security"')],
  },
  {
    name: "TWO_STEP",
    pattern: TWO_STEP,
    sources: [at(ACCOUNT_SECURITY, 'title="Two-step verification"')],
  },
  {
    name: "SIGN_IN_METHODS",
    pattern: SIGN_IN_METHODS,
    sources: [at(ACCOUNT_SECURITY, 'title="Sign-in methods"')],
  },
  {
    name: "PASSWORD_ACTION",
    pattern: PASSWORD_ACTION,
    sources: [at(ACCOUNT_SECURITY, '"Change" : "Add a password"')],
  },
  {
    name: "WEATHER_TITLE",
    pattern: WEATHER_TITLE,
    sources: [at(SKY_HERO, `\`${hole("location.name")} weather\``)],
  },
  {
    name: "BRAND_LINE",
    pattern: BRAND_LINE,
    sources: [at(SKY_HERO, "Your spice weather")],
  },
  {
    name: "ALERTS_TITLE",
    pattern: ALERTS_TITLE,
    sources: [
      at(
        "apps/web/gms/src/app/(pages)/alerts/page.tsx",
        'title="Alerts in effect"'
      ),
    ],
  },
  {
    name: "ISSUED_TITLE",
    pattern: ISSUED_TITLE,
    sources: [
      at(
        "apps/web/gms/src/app/(pages)/weather/issued/page.tsx",
        'title="Issued forecasts"'
      ),
    ],
  },
  {
    name: "NOT_FOUND",
    pattern: NOT_FOUND,
    sources: [at("apps/web/gms/src/app/not-found.tsx", "Page not found")],
  },
  {
    name: "DASHBOARD_HEADING",
    pattern: DASHBOARD_HEADING,
    sources: [at(GMSDASH_HOME, ">GMS Pro<"), at(BASIC_HOME, 'title="GMS Pro"')],
  },
  {
    name: "PRO_HEADING",
    pattern: PRO_HEADING,
    sources: [at(GMSDASH_HOME, 'title="Overview"')],
  },
  {
    name: "PRO_WARNINGS_FAILED",
    pattern: PRO_WARNINGS_FAILED,
    sources: [at(PRO_WARNINGS, "Warnings could not be loaded")],
  },
  {
    name: "PRO_WARNINGS_EMPTY",
    pattern: PRO_WARNINGS_EMPTY,
    sources: [at(PRO_WARNINGS, "No public GMS warnings are in effect.")],
  },
  {
    name: "PRO_ORGANISATIONS",
    pattern: PRO_ORGANISATIONS,
    sources: [at(GMSDASH_HOME, ">Your organisations<")],
  },
  {
    name: "WARNINGS_HEADING",
    pattern: WARNINGS_HEADING,
    sources: [
      at(BASIC_HOME, ">Warnings<"),
      at(PRO_OVERVIEW, 'aria-label="Warnings"'),
    ],
  },
  {
    name: "WARNINGS_UNAVAILABLE",
    pattern: WARNINGS_UNAVAILABLE,
    sources: [at(BASIC_HOME, ">Warnings unavailable.<")],
  },
  {
    name: "RAW_GUIDANCE_NOTE",
    pattern: RAW_GUIDANCE_NOTE,
    sources: [at(GMSDASH_HOME, "This is raw model guidance")],
  },
  {
    name: "ACCESS_EXPLAINED",
    pattern: ACCESS_EXPLAINED,
    sources: [at(GMSDASH_HOME, ">How access works<")],
  },
  {
    // The h1 of the meteogram page, not its metadata title.
    name: "METEOGRAM_HEADING",
    pattern: METEOGRAM_HEADING,
    sources: [
      at("apps/web/gmsdash/src/app/(site)/meteogram/page.tsx", ">Meteogram<"),
    ],
  },
  {
    name: "OVERVIEW",
    pattern: OVERVIEW,
    sources: [at(`${ADMIN_HOME}/page.tsx`, 'title="Overview"')],
  },
  {
    name: "AUDIT_HEADING",
    pattern: AUDIT_HEADING,
    sources: [at(`${ADMIN_HOME}/audit/page.tsx`, ">Audit log<")],
  },
  {
    name: "PEOPLE_HEADING",
    pattern: PEOPLE_HEADING,
    sources: [at(`${ADMIN_HOME}/people/page.tsx`, 'title="People"')],
  },
  {
    name: "SUPERUSERS",
    pattern: SUPERUSERS,
    sources: [at(`${ADMIN_HOME}/superusers/page.tsx`, ">Superusers<")],
  },
  {
    name: "INVITE",
    pattern: INVITE,
    sources: [
      at(
        "apps/web/admin/src/components/superuser-invitation-panels.tsx",
        '"Sending…" : "Send invitation"'
      ),
    ],
  },
  {
    name: "FORECASTS_HEADING",
    pattern: FORECASTS_HEADING,
    sources: [
      at(
        "apps/web/gaa-admin/src/components/wxproducts/impact-forecasts.tsx",
        'title="Forecasts"'
      ),
    ],
  },
  {
    name: "BOARD_HEADING",
    pattern: BOARD_HEADING,
    sources: [at(CAP_DESK, 'title="Warning board"')],
  },
  {
    name: "NEW_WARNING",
    pattern: NEW_WARNING,
    sources: [at(CAP_DESK, "> New warning <")],
  },
  {
    name: "EXERCISE_NOTICE",
    pattern: EXERCISE_NOTICE,
    sources: [
      at(
        "apps/web/cap/src/components/desk/alert-editor.tsx",
        "Status: {status}. This is not a live warning"
      ),
    ],
    shown: ["Status: Exercise. This is not a live warning"],
  },
  {
    name: "HUB_TITLE",
    pattern: HUB_TITLE,
    sources: [
      at(
        "apps/web/cap/src/app/(public)/page.tsx",
        'title: "Grenada weather alerts"'
      ),
    ],
  },
  {
    name: "VALIDATION_PASSED",
    pattern: VALIDATION_PASSED,
    sources: [at(CAP_CHECK, '"Validation passed." : "Validation failed."')],
  },
  {
    name: "APPROVE_AND_PUBLISH_BUTTON",
    pattern: APPROVE_AND_PUBLISH_BUTTON,
    sources: [at(CAP_STEPS, 'choice("Approve and publish", ["submit"')],
  },
  {
    name: "PRACTICE_NOTICE",
    pattern: PRACTICE_NOTICE,
    sources: [at(CAP_DIALOG, '"Practice: nobody is notified"')],
  },
  {
    name: "CONFIRM_PUBLISH_BUTTON",
    pattern: CONFIRM_PUBLISH_BUTTON,
    sources: [at(CAP_DIALOG, 'Alert: "Publish practice warning"')],
  },
  {
    name: "PUBLISHED_MESSAGE",
    pattern: PUBLISHED_MESSAGE,
    sources: [at(CAP_ACTIONS, 'publish: "Published."')],
  },
  {
    name: "REVIEW_PENDING",
    pattern: REVIEW_PENDING,
    sources: [at(CAP_BADGES, "Self-approved — review pending </span>")],
  },
  {
    name: "CANCEL_ALERT_BUTTON",
    pattern: CANCEL_ALERT_BUTTON,
    sources: [at(CAP_ACTIONS, "Cancel alert </Button>")],
  },
  {
    name: "CANCEL_REASON",
    pattern: CANCEL_REASON,
    sources: [at(CAP_ACTIONS, ">Cancellation reason</Label>")],
  },
  {
    name: "CONFIRM_CANCEL_BUTTON",
    pattern: CONFIRM_CANCEL_BUTTON,
    sources: [at(CAP_ACTIONS, 'action="Confirm cancellation"')],
  },
  {
    name: "CANCELLED_MESSAGE",
    pattern: CANCELLED_MESSAGE,
    sources: [at(CAP_ACTIONS, '"Cancelled. A CAP Cancel message')],
  },
  {
    name: "DOCS_HOME",
    pattern: DOCS_HOME,
    sources: [
      at("apps/web/docs/src/content/index.mdx", "# Barrels documentation"),
    ],
  },
  {
    name: "DOCS_SEARCH",
    pattern: DOCS_SEARCH,
    sources: [
      at(
        "apps/web/docs/src/app/search/page.tsx",
        "Search the documentation </h1>"
      ),
    ],
  },
  {
    name: "SIGN_IN_NOT_FINISHED",
    pattern: SIGN_IN_NOT_FINISHED,
    sources: [
      at(
        "packages/ui/src/components/sign-in-not-finished.tsx",
        'text-balance"> Sign-in did not finish <'
      ),
    ],
  },
  {
    name: "MBIA_HOME",
    pattern: MBIA_HOME,
    sources: [
      at("apps/web/mbia/src/app/page.tsx", "Flying out or flying in? </h1>"),
    ],
  },
  {
    name: "MBIA_CONTACT",
    pattern: MBIA_CONTACT,
    sources: [
      at("apps/web/mbia/src/app/contact/page.tsx", 'title="Contact us"'),
    ],
  },
  {
    name: "SIGNAL_HOME",
    pattern: SIGNAL_HOME,
    sources: [
      at(SIGNAL_FRONT, ">The latest from Signal</h1>"),
      at(SIGNAL_FRONT, '"Daily Signal" : "The latest from Signal"'),
    ],
  },
  {
    name: "SIGNAL_ABOUT",
    pattern: SIGNAL_ABOUT,
    sources: [
      at(
        "apps/web/signal/src/app/about/page.tsx",
        'title="From Grenada. For curious minds everywhere."'
      ),
    ],
  },
  {
    name: "SALESBUS_MENU",
    pattern: SALESBUS_MENU,
    sources: [
      at("apps/pwa/salesbus/src/components/van-app.tsx", 'app="Salesbus"'),
    ],
  },
  {
    name: "SHOPKEEPER_MENU",
    pattern: SHOPKEEPER_MENU,
    sources: [
      at(
        "apps/pwa/shopkeeper/src/components/shop-app.tsx",
        'app="Shop Keeper"'
      ),
    ],
  },
  {
    name: "OTHER_AMOUNT",
    pattern: OTHER_AMOUNT,
    sources: [
      at(
        "apps/pwa/shopkeeper/src/components/products.tsx",
        '<Icon className="size-5" name="plus" /> Other amount </span>'
      ),
    ],
  },
  {
    name: "CHARGE",
    pattern: CHARGE,
    sources: [
      at("apps/pwa/shopkeeper/src/components/basket.tsx", ': "Charge"}'),
    ],
  },
];
