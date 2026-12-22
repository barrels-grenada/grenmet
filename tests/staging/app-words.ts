/**
 * The words the staging journeys look for, in one place (#1634).
 *
 * A journey that waits for a heading or a button the app no longer shows goes
 * red on staging hours after the pull request that renamed it. Each entry here
 * ties the pattern a journey uses to the app source file that writes the text,
 * and tests/staging/app-words.test.mjs checks the tie on every pull request:
 *
 *   - `sources`: the file and the exact text as it stands there (white space
 *     and line breaks do not matter). Text that the app builds from parts is
 *     written as the source has it, for example `Sign in to ${appLabel}`.
 *   - `shown`: an example of what the page shows; the pattern must match it.
 *
 * A pull request that changes one of these texts changes it here as well. A
 * journey never defines a word pattern of its own: it imports it from here.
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
  /** The staging journeys (spec file names without `.spec.ts`) that use it. */
  journeys: string[];
  /** The exported constant, for the failure message. */
  name: string;
  pattern: RegExp;
  /** Examples of what is shown; the pattern must match each one. */
  shown: string[];
  sources: AppWordSource[];
}

// The sign-in helper in staging.ts, used by every signed-in journey.
const HELPER =
  "(the sign-in helper in staging.ts, used by every signed-in journey)";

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
export const SIGNED_OUT_OF_APP = /^you signed out of /iu;
export const SIGN_OUT_THIS_DEVICE = /^sign out of barrels on this phone$/iu;
export const SIGNED_OUT_THIS_PHONE =
  /^you.re signed out of barrels on this phone$/iu;
export const ACCOUNT_MENU = /your account menu$/iu;
export const SIGN_OUT_ITEM = /^sign out$/iu;

// The error page every app shows when a page breaks.
export const ERROR_BOUNDARY = /something went wrong/iu;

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
export const ORGANISATIONS_HEADING = /^your organisations$/iu;
export const RAW_GUIDANCE_NOTE = /raw model guidance/iu;
export const ACCESS_EXPLAINED = /^how access works$/iu;
export const METEOGRAM_HEADING = /^meteogram$/iu;

// Admin console (apps/web/admin).
export const OVERVIEW = /^overview$/iu;
export const AUDIT_HEADING = /^audit log$/iu;
export const PEOPLE_HEADING = /^people$/iu;
export const SUPERUSERS = /superusers/iu;
export const INVITE = /invite/iu;

// GMS portal (apps/web/gaa-admin).
export const FORECASTS_HEADING = /^forecasts$/iu;

// CAP warning desk and public hub (apps/web/cap).
// The desk has an error page of its own, with its own words.
export const DESK_ERROR = /this desk page failed/iu;
export const BOARD_HEADING = /^warning board$/iu;
export const NEW_WARNING = /^new warning$/iu;
export const EXERCISE_NOTICE =
  /status: exercise\. this is not a live warning/iu;
export const HUB_TITLE = /grenada weather alerts/iu;

// Headings of the other sites (tests/staging/sites.ts).
export const DOCS_HOME = /barrels documentation/iu;
export const DOCS_SEARCH = /search the documentation/iu;
export const CMS_SIGN_IN = /sign in with your barrels account/iu;
export const MBIA_HOME = /gateway to the spice of the caribbean/iu;
export const MBIA_CONTACT = /contact us/iu;
export const SIGNAL_HOME = /daily signal|the latest from signal/iu;
export const SIGNAL_ABOUT = /from grenada\. for curious minds/iu;

// A template-literal hole as the app source writes it: `${name}`.
const hole = (name: string): string => `\${${name}}`;

const AUTH_PAGE = "apps/web/auth/src/app/page.tsx";
const AUTH_SIGNED_OUT = "apps/web/auth/src/app/signed-out/page.tsx";
const AUTH_SIGN_IN_FORM = "apps/web/auth/src/components/SignInForm.tsx";
const AUTH_EMAIL_FORM = "apps/web/auth/src/components/EmailCodeForm.tsx";
const AUTH_OPTIONS = "apps/web/auth/src/components/sign-in-options.tsx";
const ACCOUNT_PROFILE = "apps/web/account/src/app/profile/page.tsx";
const ACCOUNT_SECURITY = "apps/web/account/src/app/security/page.tsx";
const GMSDASH_HOME = "apps/web/gmsdash/src/app/(site)/page.tsx";
const ADMIN_HOME = "apps/web/admin/src/app/(console)";
const CAP_DESK = "apps/web/cap/src/app/desk/page.tsx";

export const APP_WORDS: AppWord[] = [
  {
    name: "MORE_WAYS",
    pattern: MORE_WAYS,
    journeys: [HELPER, "public"],
    sources: [{ file: AUTH_OPTIONS, text: "More ways to sign in" }],
    shown: ["More ways to sign in"],
  },
  {
    name: "WITH_PASSWORD",
    pattern: WITH_PASSWORD,
    journeys: [HELPER, "public"],
    sources: [{ file: AUTH_OPTIONS, text: "Sign in with a password" }],
    shown: ["Sign in with a password"],
  },
  {
    name: "PASSWORD_HEADING",
    pattern: PASSWORD_HEADING,
    journeys: [HELPER],
    sources: [
      { file: AUTH_PAGE, text: `\`Sign in to ${hole("appLabel")}\`` },
      {
        file: "apps/web/auth/src/components/app-directory.tsx",
        text: 'name: "GMS Admin"',
      },
    ],
    shown: ["Sign in to GMS Admin"],
  },
  {
    name: "EMAIL",
    pattern: EMAIL,
    journeys: [HELPER, "public"],
    sources: [{ file: AUTH_EMAIL_FORM, text: "Email address </label>" }],
    shown: ["Email address"],
  },
  {
    name: "PASSWORD",
    pattern: PASSWORD,
    journeys: [HELPER],
    sources: [{ file: AUTH_SIGN_IN_FORM, text: 'label="Password"' }],
    shown: ["Password"],
  },
  {
    name: "SIGN_IN_BUTTON",
    pattern: SIGN_IN_BUTTON,
    journeys: [HELPER],
    sources: [
      { file: AUTH_SIGN_IN_FORM, text: '"Verify and sign in" : "Sign in"' },
    ],
    shown: ["Sign in"],
  },
  {
    name: "AGREE_BUTTON",
    pattern: AGREE_BUTTON,
    journeys: [HELPER],
    sources: [
      {
        file: "apps/web/auth/src/app/agree/page.tsx",
        text: 'type="submit"> Agree </button>',
      },
    ],
    shown: ["Agree"],
  },
  {
    name: "AUTHENTICATOR_CODE",
    pattern: AUTHENTICATOR_CODE,
    journeys: [HELPER],
    sources: [{ file: AUTH_SIGN_IN_FORM, text: 'label="Authenticator code"' }],
    shown: ["Authenticator code"],
  },
  {
    name: "VERIFY_AND_SIGN_IN",
    pattern: VERIFY_AND_SIGN_IN,
    journeys: [HELPER],
    sources: [
      { file: AUTH_SIGN_IN_FORM, text: '"Verify and sign in" : "Sign in"' },
    ],
    shown: ["Verify and sign in"],
  },
  {
    name: "CONTINUE",
    pattern: CONTINUE,
    journeys: ["public"],
    sources: [{ file: AUTH_EMAIL_FORM, text: '"Please wait…" : "Continue"' }],
    shown: ["Continue"],
  },
  {
    name: "SIGN_IN_PREFIX",
    pattern: SIGN_IN_PREFIX,
    journeys: ["auth-sign-out"],
    sources: [{ file: AUTH_PAGE, text: '"Sign in to your account"' }],
    shown: ["Sign in to your account"],
  },
  {
    name: "SIGN_IN_OR_CREATE",
    pattern: SIGN_IN_OR_CREATE,
    journeys: ["gms-admin-signed-out"],
    sources: [
      {
        file: AUTH_PAGE,
        text: `\`Sign in or create an account for ${hole("label")}\``,
      },
    ],
    shown: ["Sign in or create an account for GMS Admin"],
  },
  {
    name: "HR_SIGN_IN",
    pattern: HR_SIGN_IN,
    journeys: ["hr-signed-out"],
    sources: [
      {
        file: AUTH_PAGE,
        text: `\`Sign in or create an account for ${hole("label")}\``,
      },
      // The label comes from the app registry in the API.
      { file: "apps/api/fastapi/src/auth/apps.py", text: 'label="Barrels HR"' },
    ],
    shown: ["Sign in or create an account for Barrels HR"],
  },
  {
    name: "SIGNED_OUT_OF_APP",
    pattern: SIGNED_OUT_OF_APP,
    journeys: ["auth-sign-out"],
    sources: [
      { file: AUTH_SIGNED_OUT, text: `\`You signed out of ${hole("label")}\`` },
    ],
    shown: ["You signed out of this app"],
  },
  {
    name: "SIGN_OUT_THIS_DEVICE",
    pattern: SIGN_OUT_THIS_DEVICE,
    journeys: ["auth-sign-out"],
    sources: [
      {
        file: AUTH_SIGNED_OUT,
        text: "Sign out of Barrels on this phone </button>",
      },
    ],
    shown: ["Sign out of Barrels on this phone"],
  },
  {
    name: "SIGNED_OUT_THIS_PHONE",
    pattern: SIGNED_OUT_THIS_PHONE,
    journeys: ["auth-sign-out"],
    sources: [
      {
        file: AUTH_SIGNED_OUT,
        text: 'title="You\'re signed out of Barrels on this phone"',
      },
    ],
    shown: ["You're signed out of Barrels on this phone"],
  },
  {
    name: "ACCOUNT_MENU",
    pattern: ACCOUNT_MENU,
    journeys: ["auth-sign-out"],
    sources: [
      {
        file: "apps/web/account/src/components/avatar-menu.tsx",
        text: `\`${hole("initials")}, your account menu\``,
      },
    ],
    shown: ["EW, your account menu"],
  },
  {
    name: "SIGN_OUT_ITEM",
    pattern: SIGN_OUT_ITEM,
    journeys: ["auth-sign-out"],
    sources: [
      {
        file: "apps/web/account/src/components/avatar-menu.tsx",
        text: '<LogOut aria-hidden="true" /> Sign out',
      },
    ],
    shown: ["Sign out"],
  },
  // The error page: one entry per app a journey opens.
  {
    name: "ERROR_BOUNDARY",
    pattern: ERROR_BOUNDARY,
    journeys: ["auth-sign-out", "account-profile-security"],
    sources: [
      {
        file: "apps/web/account/src/app/error.tsx",
        text: "Something went wrong.",
      },
    ],
    shown: ["Something went wrong. Try again in a moment."],
  },
  {
    name: "ERROR_BOUNDARY",
    pattern: ERROR_BOUNDARY,
    journeys: [
      "admin-sign-in.signed-in",
      "admin-audit.signed-in",
      "admin-people.signed-in",
    ],
    sources: [
      {
        file: "apps/web/admin/src/components/route-error-content.tsx",
        text: "Something went wrong.",
      },
    ],
    shown: ["Something went wrong. Try again in a moment."],
  },
  {
    name: "ERROR_BOUNDARY",
    pattern: ERROR_BOUNDARY,
    journeys: ["gmsdash-dashboard"],
    sources: [
      {
        file: "apps/web/gmsdash/src/app/error.tsx",
        text: "Something went wrong.",
      },
    ],
    shown: ["Something went wrong. Try again in a moment."],
  },
  {
    name: "ERROR_BOUNDARY",
    pattern: ERROR_BOUNDARY,
    journeys: ["signed-in", "gms-forecasts-desk.signed-in"],
    sources: [
      {
        file: "apps/web/gaa-admin/src/app/global-error.tsx",
        text: "<h2>Something went wrong</h2>",
      },
    ],
    shown: ["Something went wrong"],
  },
  {
    name: "PERSONAL_INFO",
    pattern: PERSONAL_INFO,
    journeys: ["auth-sign-out", "account-profile-security"],
    sources: [{ file: ACCOUNT_PROFILE, text: 'title="Personal info"' }],
    shown: ["Personal info"],
  },
  {
    name: "DETAILS",
    pattern: DETAILS,
    journeys: ["account-profile-security"],
    sources: [{ file: ACCOUNT_PROFILE, text: 'title="Details"' }],
    shown: ["Details"],
  },
  {
    name: "EDIT_NAME",
    pattern: EDIT_NAME,
    journeys: ["account-profile-security"],
    sources: [{ file: ACCOUNT_PROFILE, text: '"Add your name" : "Edit name"' }],
    shown: ["Edit name", "Add your name"],
  },
  {
    name: "SECURITY",
    pattern: SECURITY,
    journeys: ["account-profile-security"],
    sources: [{ file: ACCOUNT_SECURITY, text: 'title="Security"' }],
    shown: ["Security"],
  },
  {
    name: "TWO_STEP",
    pattern: TWO_STEP,
    journeys: ["account-profile-security"],
    sources: [
      { file: ACCOUNT_SECURITY, text: 'title="Two-step verification"' },
    ],
    shown: ["Two-step verification"],
  },
  {
    name: "SIGN_IN_METHODS",
    pattern: SIGN_IN_METHODS,
    journeys: ["account-profile-security"],
    sources: [{ file: ACCOUNT_SECURITY, text: 'title="Sign-in methods"' }],
    shown: ["Sign-in methods"],
  },
  {
    name: "PASSWORD_ACTION",
    pattern: PASSWORD_ACTION,
    journeys: ["account-profile-security"],
    sources: [{ file: ACCOUNT_SECURITY, text: '"Change" : "Add a password"' }],
    shown: ["Change", "Add a password"],
  },
  {
    name: "WEATHER_TITLE",
    pattern: WEATHER_TITLE,
    journeys: ["public"],
    sources: [
      {
        file: "apps/web/gms/src/components/home/sky-hero.tsx",
        text: `\`${hole("location.name")} weather\``,
      },
    ],
    shown: ["Grenada weather"],
  },
  {
    name: "BRAND_LINE",
    pattern: BRAND_LINE,
    journeys: ["public"],
    sources: [
      {
        file: "apps/web/gms/src/components/home/sky-hero.tsx",
        text: "Your spice weather",
      },
    ],
    shown: ["Your spice weather"],
  },
  {
    name: "ALERTS_TITLE",
    pattern: ALERTS_TITLE,
    journeys: ["public"],
    sources: [
      {
        file: "apps/web/gms/src/app/(pages)/alerts/page.tsx",
        text: 'title="Alerts in effect"',
      },
    ],
    shown: ["Alerts in effect"],
  },
  {
    name: "ISSUED_TITLE",
    pattern: ISSUED_TITLE,
    journeys: ["public"],
    sources: [
      {
        file: "apps/web/gms/src/app/(pages)/weather/issued/page.tsx",
        text: 'title="Issued forecasts"',
      },
    ],
    shown: ["Issued forecasts"],
  },
  {
    name: "NOT_FOUND",
    pattern: NOT_FOUND,
    journeys: ["public"],
    sources: [
      { file: "apps/web/gms/src/app/not-found.tsx", text: "Page not found" },
    ],
    shown: ["Page not found"],
  },
  {
    name: "DASHBOARD_HEADING",
    pattern: DASHBOARD_HEADING,
    journeys: ["gmsdash-dashboard", "gmsdash-public-home"],
    sources: [{ file: GMSDASH_HOME, text: ">GMS Pro</h1>" }],
    shown: ["GMS Pro"],
  },
  {
    name: "ORGANISATIONS_HEADING",
    pattern: ORGANISATIONS_HEADING,
    journeys: ["gmsdash-dashboard"],
    sources: [{ file: GMSDASH_HOME, text: ">Your organisations</h2>" }],
    shown: ["Your organisations"],
  },
  {
    name: "RAW_GUIDANCE_NOTE",
    pattern: RAW_GUIDANCE_NOTE,
    journeys: ["gmsdash-dashboard"],
    sources: [{ file: GMSDASH_HOME, text: "This is raw model guidance" }],
    shown: ["This is raw model guidance, not an official GMS forecast."],
  },
  {
    name: "ACCESS_EXPLAINED",
    pattern: ACCESS_EXPLAINED,
    journeys: ["gmsdash-public-home"],
    sources: [{ file: GMSDASH_HOME, text: ">How access works</h2>" }],
    shown: ["How access works"],
  },
  {
    name: "METEOGRAM_HEADING",
    pattern: METEOGRAM_HEADING,
    journeys: ["gmsdash-signed-out"],
    sources: [
      {
        file: "apps/web/gmsdash/src/app/(site)/meteogram/page.tsx",
        text: 'title: "Meteogram"',
      },
    ],
    shown: ["Meteogram"],
  },
  {
    name: "OVERVIEW",
    pattern: OVERVIEW,
    journeys: ["admin-staff-only", "admin-sign-in.signed-in"],
    sources: [{ file: `${ADMIN_HOME}/page.tsx`, text: 'title="Overview"' }],
    shown: ["Overview"],
  },
  {
    name: "AUDIT_HEADING",
    pattern: AUDIT_HEADING,
    journeys: ["admin-audit.signed-in"],
    sources: [
      { file: `${ADMIN_HOME}/audit/page.tsx`, text: ">Audit log</h1>" },
    ],
    shown: ["Audit log"],
  },
  {
    name: "PEOPLE_HEADING",
    pattern: PEOPLE_HEADING,
    journeys: ["admin-people.signed-in"],
    sources: [
      { file: `${ADMIN_HOME}/people/page.tsx`, text: 'title="People"' },
    ],
    shown: ["People"],
  },
  {
    name: "SUPERUSERS",
    pattern: SUPERUSERS,
    journeys: ["admin-superusers-denied"],
    sources: [
      { file: `${ADMIN_HOME}/superusers/page.tsx`, text: ">Superusers</h1>" },
    ],
    shown: ["Superusers"],
  },
  {
    name: "INVITE",
    pattern: INVITE,
    journeys: ["admin-superusers-denied"],
    sources: [
      { file: `${ADMIN_HOME}/superusers/page.tsx`, text: "Invite superuser" },
    ],
    shown: ["Invite superuser"],
  },
  {
    name: "FORECASTS_HEADING",
    pattern: FORECASTS_HEADING,
    journeys: ["gms-forecasts-desk.signed-in"],
    sources: [
      {
        file: "apps/web/gaa-admin/src/components/wxproducts/impact-forecasts.tsx",
        text: 'title="Forecasts"',
      },
    ],
    shown: ["Forecasts"],
  },
  {
    name: "DESK_ERROR",
    pattern: DESK_ERROR,
    journeys: ["cap-warning-cycle.signed-in"],
    sources: [
      {
        file: "apps/web/cap/src/app/desk/error.tsx",
        text: "This desk page failed",
      },
    ],
    shown: ["This desk page failed"],
  },
  {
    name: "BOARD_HEADING",
    pattern: BOARD_HEADING,
    journeys: ["cap-desk-signed-out", "cap-warning-cycle.signed-in"],
    sources: [{ file: CAP_DESK, text: 'title="Warning board"' }],
    shown: ["Warning board"],
  },
  {
    name: "NEW_WARNING",
    pattern: NEW_WARNING,
    journeys: ["cap-warning-cycle.signed-in"],
    sources: [{ file: CAP_DESK, text: "New warning </Link>" }],
    shown: ["New warning"],
  },
  {
    name: "EXERCISE_NOTICE",
    pattern: EXERCISE_NOTICE,
    journeys: ["cap-warning-cycle.signed-in"],
    sources: [
      {
        file: "apps/web/cap/src/components/desk/alert-editor.tsx",
        text: "Status: {status}. This is not a live warning",
      },
    ],
    shown: ["Status: Exercise. This is not a live warning"],
  },
  {
    name: "HUB_TITLE",
    pattern: HUB_TITLE,
    journeys: ["cap-public-alerts"],
    sources: [
      {
        file: "apps/web/cap/src/app/(public)/page.tsx",
        text: 'title: "Grenada weather alerts"',
      },
    ],
    shown: ["Grenada weather alerts"],
  },
  {
    name: "DOCS_HOME",
    pattern: DOCS_HOME,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/docs/src/content/index.mdx",
        text: "# Barrels documentation",
      },
    ],
    shown: ["Barrels documentation"],
  },
  {
    name: "DOCS_SEARCH",
    pattern: DOCS_SEARCH,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/docs/src/app/search/page.tsx",
        text: "Search the documentation </h1>",
      },
    ],
    shown: ["Search the documentation"],
  },
  {
    name: "CMS_SIGN_IN",
    pattern: CMS_SIGN_IN,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/cms/src/app/(auth)/signin/page.tsx",
        text: "<h1>Sign in with your Barrels account</h1>",
      },
    ],
    shown: ["Sign in with your Barrels account"],
  },
  {
    name: "MBIA_HOME",
    pattern: MBIA_HOME,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/mbia/src/app/page.tsx",
        text: "Gateway to the Spice of the Caribbean </h1>",
      },
    ],
    shown: ["Gateway to the Spice of the Caribbean"],
  },
  {
    name: "MBIA_CONTACT",
    pattern: MBIA_CONTACT,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/mbia/src/app/contact/page.tsx",
        text: 'title="Contact us"',
      },
    ],
    shown: ["Contact us"],
  },
  {
    name: "SIGNAL_HOME",
    pattern: SIGNAL_HOME,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/signal/src/app/page.tsx",
        text: '<h1 className="py-8 font-serif text-4xl">The latest from Signal</h1>',
      },
      { file: "apps/web/signal/src/app/page.tsx", text: '"Daily Signal"' },
    ],
    shown: ["The latest from Signal", "Daily Signal"],
  },
  {
    name: "SIGNAL_ABOUT",
    pattern: SIGNAL_ABOUT,
    journeys: ["sites"],
    sources: [
      {
        file: "apps/web/signal/src/app/about/page.tsx",
        text: 'title="From Grenada. For curious minds everywhere."',
      },
    ],
    shown: ["From Grenada. For curious minds everywhere."],
  },
];
