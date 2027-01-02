import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { env as processEnv } from "node:process";
import test, { before } from "node:test";
import { pathToFileURL } from "node:url";
import {
  apiOriginFor,
  cspForApi,
  PRODUCTION_API_ORIGIN,
  STAGING_API_ORIGIN,
} from "./api-origin.mjs";
import { NOINDEX_ROBOTS } from "./build.mjs";
import {
  awaitingToken,
  CHECK_FAILED_TEXT,
  createTokenGate,
  NOTIFY_SUCCESS,
  notifyResultText,
  notifyRoute,
  STATUS_TEXT,
  statusPageText,
  withToken,
} from "./form-logic.mjs";

import { loadSharedHeader } from "./store.build.mjs";

// Every test below reads dist/, so build it first. A test key is used so the
// Notify me forms are built; the no-key build is tested on its own.
const CONNECT_SRC = /connect-src ([^;]*);/u;
const QUOTED = /"([^"]+)"/u;
const RETIRED_MARK_ROLE = /--barrels-(?:(?:color|dark)-)?mark-bar\b/u;
const BARRELS_STYLES = new URL(
  "../../../packages/ui/src/styles/barrels.css",
  import.meta.url
);
const BUILD = new URL("./build.mjs", import.meta.url).pathname;
const TEST_SITE_KEY = "0xTESTKEY";
// The tests read the live site (branch main) unless they name another branch.
const LIVE_BUILD = { ...processEnv, CF_PAGES_BRANCH: "main" };
const buildWith = (key) =>
  execFileSync("node", [BUILD, key], { env: LIVE_BUILD });
before(() => {
  buildWith(TEST_SITE_KEY);
});

const HIDDEN_PRIVACY_CARD = /<section[^>]*hidden[^>]*id="analytics-settings"/su;
const PRIVACY_CHOICES_LINK =
  /<button[^>]*id="analytics-open"[^>]*>\s*Privacy choices\s*<\/button>/su;
const PRIVACY_REGION = /<section[^>]*aria-label="Privacy"/su;
const OVERCLAIM = /certified|ISO\s?\d|Microsoft Partner|Google Partner/iu;
const ELEMENT_ID = /\sid="([\w-]+)"/gu;
const WHITESPACE = /\s+/u;
const LOCAL_SRC = /src="\/[^"]+"/u;
const DESCRIBED_BY = /aria-describedby="([^"]+)"/gu;
const SCRIPT_OPEN = /<script\b([^>]*)>/giu;
const SCRIPT_SRC = /<script[^>]*src="([^"]+)"/giu;
const STYLE_BLOCK = /<style\b/u;
const STYLE_ATTRIBUTE = /\sstyle="/u;
const EVENT_ATTRIBUTE = /\son[a-z]+="/iu;
const H1_TAG = /<h1>/gu;
const CSS_VARIABLE = /var\((--[\w-]+)\)/gu;
const NEWSLETTER_LABEL = /<label for="newsletter-email">/u;
const GOOGLE_TAG_MANAGER = /googletagmanager/iu;
const CLOUDFLARE_CHALLENGES = /challenges\.cloudflare\.com/iu;
const NOT_FOUND_TITLE = /<h1>Page not found<\/h1>/u;
const COMING_SOON_LINE = /^- Coming soon \(no public site yet\): (.+)$/mu;
const BABYDOLL_NAME = /babydoll/iu;
const CONTACT_FIELD = /"(telephone|email|address)"/u;
const TITLE_TAG = /<title>([^<]+)<\/title>/u;
const TITLE_TAG_PRESENT = /<title>[^<]+<\/title>/u;
const DESCRIPTION_TAG = /<meta\s+content="([^"]+)"\s+name="description"/u;
const DESCRIPTION_TAG_LONG =
  /<meta\s+content="[^"]{40,}"\s+name="description"/u;
const VAGUE_LINK = /<a[^>]*>\s*(here|click here|read more|more)\s*<\/a>/iu;
const CARD_RULE = /\.card \{[^}]*\}/u;
const TEXT_PRIMARY_DECL = /color: var\(--barrels-ink\)/u;
const PANEL_BG_DECL = /background: var\(--barrels-mist\)/u;
const CANONICAL_LINK = /<link href="([^"]+)" rel="canonical">/u;

// Module-level patterns for the layout and legal-page checks.
const CSS_MAX_WIDTH = /max-width: 80rem;/u;
const CSS_CENTRED = /margin-inline: auto;/u;
const MEDIA_TABLET = /@media \(min-width: 40rem\)/u;
const MEDIA_DESKTOP = /@media \(min-width: 64rem\)/u;
const MEDIA_WIDE = /@media \(min-width: 80rem\)/u;
const GRID_THREE = /repeat\(3, minmax\(0, 1fr\)\)/u;
const VIEWPORT_COVER = /viewport-fit=cover/u;
const PADDING_TOP_HEADING =
  /padding-top: max\(\s*var\(--line-height-heading-md\),\s*env\(safe-area-inset-top, 0px\)\s*\);/u;
const PADDING_BOTTOM_HEADING =
  /padding-bottom: max\(\s*var\(--line-height-heading-md\),\s*env\(safe-area-inset-bottom, 0px\)\s*\);/u;
const PADDING_TOP_BODY =
  /padding-top: max\(\s*var\(--line-height-body-base\),\s*env\(safe-area-inset-top, 0px\)\s*\);/u;
const PADDING_BOTTOM_PRIVACY =
  /padding-bottom: calc\(\s*var\(--line-height-heading-lg\)\s*\*\s*8\s*\+\s*env\(safe-area-inset-bottom, 0px\)\s*\);/u;
const LEGAL_H1 = /<h1>(Terms of service|Privacy policy)<\/h1>/u;
const WHITESPACE_RUN = /\s+/gu;
const FILE_EXTENSION = /\.[a-z0-9]+$/iu;
const TRAILING_SLASH = /\/$/u;

const HEADER_APPS = /<ul class="shared-header-grid-list">([\s\S]*?)<\/ul>/u;
const HEADER_APP_PICTURE =
  /<span aria-hidden="true" class="icon [a-z]+"><svg [\s\S]+<\/svg><\/span><span>[^<]+<\/span><\/a>$/u;

const PAGES = [
  "index.html",
  "services/index.html",
  "work-with-us/index.html",
  "contact/index.html",
  "terms/index.html",
  "privacy/index.html",
  "privacy/subprocessors/index.html",
  "subscribe/status/index.html",
  // Served with status 404 by Cloudflare Pages (and Vercel) for unknown paths.
  "404.html",
];

const readBuilt = (path) =>
  readFileSync(new URL(`./dist/${path}`, import.meta.url), "utf8");
// Links without their content version, which has its own tests.
const VERSION = /\?v=[0-9a-f]{12}(?=")/gu;
const read = (path) => readBuilt(path).replace(VERSION, "");

// Hosts of every absolute or protocol-relative URL in a text, parsed with
// `new URL` so a host is compared exactly instead of matched as a substring.
const URL_IN_TEXT = /(?:https?:)?\/\/[^\s"'<>()]+/gu;
const hostsIn = (text) =>
  (text.match(URL_IN_TEXT) ?? [])
    .filter((candidate) => URL.canParse(candidate, "https://base.invalid"))
    .map((candidate) => new URL(candidate, "https://base.invalid").hostname);

// Whether any URL in a text has exactly this host.
const mentionsHost = (text, host) =>
  hostsIn(text).some((found) => found === host);

// Source tokens of one CSP directive (name in lower case), e.g. connect-src -> ["https://a.example", ...].
const directiveSources = (csp, name) => {
  const part = csp
    .split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.split(WHITESPACE)[0].toLowerCase() === name);
  return part ? part.split(WHITESPACE).slice(1) : [];
};
// Whether a CSP source list allows exactly this origin (scheme, host and port).
const allowsOrigin = (sources, origin) =>
  sources.some(
    (source) => URL.canParse(source) && new URL(source).origin === origin
  );

test("holding page ships accessible content and only local analytics wiring", () => {
  const html = read("index.html");
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes("<main") && html.includes("<h1>"));
  assert.ok(html.includes('src="/analytics.mjs"'));
  // Positive control: the URL parser must still find the links it should.
  assert.ok(
    mentionsHost(html, "status.barrels.gd"),
    "URL parser finds the status link"
  );
  assert.ok(
    !(
      mentionsHost(html, "googletagmanager.com") ||
      mentionsHost(html, "www.googletagmanager.com")
    ),
    "holding page never loads Google Tag Manager directly"
  );
  // Loose guard: no mention of the name at all, however it is written.
  assert.doesNotMatch(html, GOOGLE_TAG_MANAGER);
  // The prompt starts hidden; analytics.mjs reveals it only where optional
  // analytics is configured. The footer link reopens it.
  assert.match(html, HIDDEN_PRIVACY_CARD);
  assert.match(html, PRIVACY_REGION);
  assert.match(html, PRIVACY_CHOICES_LINK);
  for (const label of ["Accept", "Decline"])
    assert.match(html, new RegExp(`>${label}</button>`, "u"));
  assert.ok(
    html.includes('<a class="privacy-link" href="/privacy/">Details</a>')
  );
});

test("every page is built from the shared partials and exists in dist", () => {
  for (const page of PAGES) {
    assert.ok(existsSync(new URL(`./dist/${page}`, import.meta.url)), page);
    const html = read(page);
    assert.ok(!html.includes("@include"), `${page} has an unresolved include`);
    assert.ok(html.includes('class="skip-link"'), `${page} skip link`);
    assert.ok(html.includes('class="site-footer"'), `${page} footer`);
    assert.match(html, HIDDEN_PRIVACY_CARD, `${page} privacy card`);
    assert.equal((html.match(H1_TAG) ?? []).length, 1, `${page} one h1`);
  }
});

test("work with us page says who Barrels is and lists no clients", () => {
  const html = read("work-with-us/index.html").split(WHITESPACE).join(" ");
  assert.ok(html.includes("software-led technology company"));
  assert.ok(!html.includes("Our work"));
  assert.ok(!html.includes("Grenada Airports Authority"));
  assert.ok(!html.includes("Grenada Meteorological Service"));
  assert.ok(!OVERCLAIM.test(html));
});

const SERVICE_NAME =
  /<li class="service">\s*<h3>([^<]+)<\/h3>\s*<p>[^<]+<\/p>/gu;
const PARENTHETICAL = / \(.*\)$/u;
const OFFER = /<section aria-labelledby="([\w-]+)" class="offer \w+">/gu;
const EXPECTED_SERVICES = [
  "Web and Software",
  "Website Care",
  "Business Software (Barrels Business)",
  "Systems and Payment Integrations",
  "Digital Marketing and Design",
  "Managed IT",
  "Cloud and Security",
  "Backup and Disaster Recovery",
  "Networking, Wi-Fi and CCTV",
  "Data and Business Analysis",
  "AI and Automation",
  "Weather, Aviation and Climate Data",
  "Research and Reports",
  "Consulting and Digital Strategy",
  "Training and Workshops (Barrels Academy)",
];

test("services page starts with our apps, then the catalogue in three groups, each service once", () => {
  const html = read("services/index.html");
  assert.deepEqual(
    [...html.matchAll(OFFER)].map(([, id]) => id),
    ["apps-title", "built-title", "it-title", "data-title"]
  );
  assert.deepEqual(
    [...html.matchAll(SERVICE_NAME)].map(([, name]) => name),
    EXPECTED_SERVICES.map((name) => name.replace(PARENTHETICAL, ""))
  );
  assert.ok(html.includes("DRAFT COPY"), "services copy is marked as draft");
  assert.ok(!OVERCLAIM.test(html));
});

test("contact form is labelled, validated in place and posts to the barrels site", () => {
  const html = read("contact/index.html");
  assert.ok(html.includes('id="contact-form"'));
  assert.ok(html.includes('method="post"'));
  for (const field of ["name", "email", "subject", "message"]) {
    assert.ok(
      html.includes(`<label for="contact-${field}">`),
      `label for ${field}`
    );
    assert.ok(
      html.includes(`id="contact-${field}-error"`),
      `error for ${field}`
    );
  }
  assert.ok(html.includes('type="email"'));
  assert.ok(html.includes('name="website"'), "honeypot field present");
  assert.ok(html.includes('aria-live="polite"'), "status region announced");
  assert.ok(html.includes("<noscript>"), "no-JavaScript notice");
});

test("newsletter form has a labelled email field and the honeypot", () => {
  const html = read("index.html");
  assert.ok(html.includes('id="newsletter-form"'));
  assert.match(html, NEWSLETTER_LABEL);
  assert.ok(html.includes('id="newsletter-email"'));
  assert.ok(html.includes('name="website"'));
  assert.ok(html.includes("novalidate"));
});

test("every described field refers to an element that exists", () => {
  for (const page of PAGES) {
    const html = read(page);
    const ids = new Set([...html.matchAll(ELEMENT_ID)].map((m) => m[1]));
    for (const [, refs] of html.matchAll(DESCRIBED_BY))
      for (const ref of refs.split(WHITESPACE))
        assert.ok(ids.has(ref), `${page} describes missing #${ref}`);
  }
});

test("pages keep to the CSP: no inline script, style or event handlers", () => {
  for (const page of PAGES) {
    const html = read(page);
    for (const [, tag] of html.matchAll(SCRIPT_OPEN)) {
      // Structured data is a non-executing JSON block, so CSP does not apply to it.
      if (tag.includes('type="application/ld+json"')) continue;
      assert.match(tag, LOCAL_SRC, `${page} inline script`);
    }
    assert.ok(!STYLE_BLOCK.test(html), `${page} inline style block`);
    assert.ok(!STYLE_ATTRIBUTE.test(html), `${page} inline style attribute`);
    assert.ok(!EVENT_ATTRIBUTE.test(html), `${page} inline event handler`);
  }
});

// The CONTACT_URL template literal: `${API_ORIGIN}<path>`.
const CONTACT_URL_TEMPLATE = /const CONTACT_URL = `\$\{API_ORIGIN\}([^`]*)`;/u;
const DEPRECATED_CONTACT_PATH = "/api/v1/contact/messages";
const CONTACT_SITE_PATH = "/api/v1/contact/public/barrels/messages";

test("contact form targets the per-site barrels route, not the deprecated one", () => {
  const forms = read("forms.mjs");
  const match = forms.match(CONTACT_URL_TEMPLATE);
  assert.ok(match, "CONTACT_URL is API_ORIGIN plus a constant path");
  const path = match[1];
  assert.ok(!path.includes("${"), "contact path has no interpolated values");
  // Parse the path (never substring-match it), with a placeholder origin.
  const contact = new URL(path, "https://api.invalid");
  assert.equal(
    contact.origin,
    "https://api.invalid",
    "path stays on the API origin"
  );
  assert.equal(contact.search, "", "no query string carries visitor data");
  assert.equal(contact.hash, "", "no fragment carries visitor data");
  assert.equal(contact.pathname, CONTACT_SITE_PATH);
  assert.notEqual(contact.pathname, DEPRECATED_CONTACT_PATH);
  // Positive control: the deprecated path is still a valid URL path to parse.
  assert.equal(
    new URL(DEPRECATED_CONTACT_PATH, "https://api.invalid").pathname,
    DEPRECATED_CONTACT_PATH
  );
  // The body no longer names the site; the path does.
  assert.ok(
    !forms.includes('site: "barrels"'),
    "contact body has no site field"
  );
  // The API origin comes from the build (#2183); forms.mjs never names production.
  assert.ok(forms.includes('from "./api-config.mjs"'));
  assert.ok(
    !quotedOrigins(forms).includes(PRODUCTION_API_ORIGIN),
    "forms.mjs does not name the production API origin"
  );
});

// Origins of every http(s) URL inside "double", 'single' or `template` quotes,
// ending at the matching quote or at a template placeholder.
const quotedOrigins = (source) =>
  [...source.matchAll(/(["'`])(https?:\/\/(?:(?!\1|\$\{).)+)/gu)].map(
    ([, , candidate]) => new URL(candidate).origin
  );

test("quotedOrigins finds URLs in all three quote styles", () => {
  const samples = [
    'const a = "https://api.barrels.gd/x";',
    "const a = 'https://api.barrels.gd/x';",
    "const a = `https://api.barrels.gd/x`;",
    ["const a = `https://api.barrels.gd", "$", "{path}`;"].join(""),
  ];
  for (const sample of samples)
    assert.deepEqual(quotedOrigins(sample), [PRODUCTION_API_ORIGIN], sample);
  assert.deepEqual(
    quotedOrigins(["const a = `", "$", "{API_ORIGIN}/x`;"].join("")),
    []
  );
});

const buildEnv = (env) =>
  execFileSync("node", [BUILD, TEST_SITE_KEY], {
    env: { ...LIVE_BUILD, ...env },
  });

test("apiOriginFor: production only for the main branch (#2183)", () => {
  assert.equal(
    apiOriginFor({ CF_PAGES_BRANCH: "main" }),
    PRODUCTION_API_ORIGIN
  );
  for (const env of [
    {},
    { CF_PAGES_BRANCH: "dev" },
    { CF_PAGES_BRANCH: "main-fix" },
    { CF_PAGES_BRANCH: "" },
    { VERCEL_ENV: "production" }, // Vercel is exited: ignored
  ])
    assert.equal(apiOriginFor(env), STAGING_API_ORIGIN, JSON.stringify(env));
});

test("a preview build calls staging; the main build calls production (#2183)", () => {
  try {
    for (const [env, origin] of [
      [{ CF_PAGES_BRANCH: "dev" }, STAGING_API_ORIGIN],
      [{ CF_PAGES_BRANCH: "" }, STAGING_API_ORIGIN],
      [{ CF_PAGES_BRANCH: "main" }, PRODUCTION_API_ORIGIN],
    ]) {
      buildEnv(env);
      assert.equal(
        read("api-config.mjs"),
        `export const API_ORIGIN = ${JSON.stringify(origin)};\n`
      );
      const connect = read("_headers").match(CONNECT_SRC)[1].split(" ");
      assert.ok(connect.includes(origin), "CSP allows the build's API");
      const other =
        origin === STAGING_API_ORIGIN
          ? PRODUCTION_API_ORIGIN
          : STAGING_API_ORIGIN;
      assert.ok(!connect.includes(other), "CSP does not allow the other API");
    }
  } finally {
    buildEnv({});
  }
});

const LINKING_FILE = /\.html$|^llms\.txt$|^forecast-logic\.mjs$/u;
// The status page has no staging copy and only shows the live services.
const LIVE_APP =
  /https:\/\/(?:(?:www\.)?babydollbeautybar\.com|(?!status\.)(?:[a-z0-9-]+\.)?barrels\.gd)(?![\w-]|\.\w)/u;

test("a test copy links to no live app; the main build only to live ones", () => {
  const linking = () =>
    readdirSync(new URL("./dist/", import.meta.url), { recursive: true })
      .filter((file) => LINKING_FILE.test(file))
      .map((file) => [file, read(file)]);
  try {
    // The preview of a pull request is built with no branch name.
    for (const branch of ["staging", "dev", ""]) {
      buildEnv({ CF_PAGES_BRANCH: branch });
      const files = linking();
      assert.ok(files.length > 9, "every page was read");
      for (const [file, text] of files)
        assert.doesNotMatch(text, LIVE_APP, `${file} on "${branch}"`);
      assert.ok(
        read("index.html").includes(
          'href="https://bookings.staging.barrels.gd/studio/signup"'
        )
      );
    }
    buildEnv({ CF_PAGES_BRANCH: "main" });
    for (const [file, text] of linking())
      assert.ok(!text.includes("staging.barrels.gd"), `${file} on main`);
  } finally {
    buildEnv({});
  }
});

test("the Authority's website is a link in the travel band", () => {
  const html = read("index.html");
  const airport = html.slice(
    html.indexOf('id="travel"'),
    html.indexOf('id="business"')
  );
  assert.ok(airport.includes('href="https://gaa.barrels.gd"'));
  assert.ok(!html.includes('data-soon-id="gaa"'));
});

// Every link from a page, script or style to a file of our own.
const OWN_FILE =
  /(?:\b(?:href|src)="|\burl\(")(\/[\w./-]+\.\w+)([^"]*)"|\bfrom "(\.\/[\w.-]+)([^"]*)";/gu;
const LOADING_FILE = /\.(?:html|css|m?js)$/u;
const STYLE_VERSION = /a\.css\?v=(\w+)/u;
const SCRIPT_VERSION = /a\.mjs\?v=(\w+)/u;
const NO_VERSION = /gets no version/u;
const LOADS_ITSELF = /loads itself/u;
const HAS_VERSION = /^\?v=[0-9a-f]{12}$/u;

test("every file a page loads has a version in its address, the same one everywhere", () => {
  const files = readdirSync(new URL("./dist/", import.meta.url), {
    recursive: true,
  }).filter((file) => LOADING_FILE.test(file));
  const seen = new Map();
  for (const file of files)
    for (const [, path, query, module, moduleQuery] of readBuilt(file).matchAll(
      OWN_FILE
    )) {
      const target = path ?? module.slice(1);
      const version = query ?? moduleQuery;
      assert.match(version, HAS_VERSION, `${target} in ${file}`);
      assert.equal(
        seen.get(target) ?? version,
        version,
        `${target} in ${file}`
      );
      seen.set(target, version);
      assert.ok(existsSync(new URL(`./dist${target}`, import.meta.url)));
    }
  for (const target of ["/tokens.css", "/style.css", "/home.css", "/store.mjs"])
    assert.ok(seen.has(target), target);
  assert.ok(seen.has("/circles.mjs"), "modules loaded by a script too");
});

// A small site: a page, a style with a font, and a script with a module.
const builtSite = (changes = {}) => {
  const folder = mkdtempSync(`${tmpdir()}/versions-`);
  const output = pathToFileURL(`${folder}/`);
  const files = {
    "index.html":
      '<link href="/a.css" rel="stylesheet"><script src="/a.mjs"></script><a href="/contact/">',
    "a.css": '@font-face { src: url("/f.woff2") }',
    "f.woff2": "font",
    "a.mjs": 'import { b } from "./b.mjs";\n',
    "b.mjs": "export const b = 1;\n",
    ...changes,
  };
  try {
    for (const [name, text] of Object.entries(files))
      writeFileSync(new URL(name, output), text);
    versionAssets(output, ["index.html"]);
    const page = readFileSync(new URL("index.html", output), "utf8");
    assert.ok(page.includes('<a href="/contact/">'), "page links stay");
    return {
      style: page.match(STYLE_VERSION)[1],
      script: page.match(SCRIPT_VERSION)[1],
    };
  } finally {
    rmSync(folder, { recursive: true });
  }
};

test("a version changes with the file or anything it loads, and only then", () => {
  const first = builtSite();
  assert.deepEqual(builtSite(), first, "the same files, the same addresses");

  const module = builtSite({ "b.mjs": "export const b = 2;\n" });
  assert.notEqual(module.script, first.script);
  assert.equal(module.style, first.style);
  const font = builtSite({ "f.woff2": "new font" });
  assert.notEqual(font.style, first.style);
  assert.equal(font.script, first.script);
});

test("the build stops at a file that would get no version", () => {
  for (const script of [
    'const b = await import("./b.mjs");\n',
    'import "./b.mjs";\n',
    "import { b } from './b.mjs';\n",
  ])
    assert.throws(() => builtSite({ "a.mjs": script }), NO_VERSION, script);
  assert.throws(() => builtSite({ "a.css": '@import "/b.css";' }), NO_VERSION);
  assert.throws(
    () => builtSite({ "b.mjs": 'import { a } from "./a.mjs";\n' }),
    LOADS_ITSELF
  );
});

test("forms post JSON to FastAPI with the barrels list, never a native submit", () => {
  const forms = read("forms.mjs");
  assert.ok(forms.includes("/api/v1/subscriptions"));
  assert.ok(forms.includes('list_key: "barrels"'));
  assert.ok(forms.includes("event.preventDefault()"));
  assert.ok(forms.includes('"Content-Type": "application/json"'));
  // Honeypot: a filled field is never sent.
  assert.ok(forms.includes('input[name="website"]'));
});

test("subscription status page maps the API result values", () => {
  const html = read("subscribe/status/index.html");
  assert.ok(html.includes('id="status-text"'));
  assert.ok(html.includes('content="noindex"'));
  const logic = read("form-logic.mjs");
  for (const result of ["confirmed", "unsubscribed", "invalid"])
    assert.ok(logic.includes(`${result}:`), `status text for ${result}`);
  assert.ok(html.includes('id="status-eyebrow"'));
  assert.ok(read("forms.mjs").includes('from "./app-names.mjs"'));
});

// #2645: a confirmed Notify me sign-up names the app from the catalogue.
const NAMES = { automotive: "Automotive" };
const statusFor = (query) => statusPageText(new URLSearchParams(query), NAMES);

test("status page names the app for a confirmed Notify me sign-up", () => {
  assert.deepEqual(statusFor("result=confirmed&list=app-open&app=automotive"), {
    eyebrow: "Notify me",
    text: "You're on the list for Automotive. We'll email you once, when it opens.",
  });
});

test("status page keeps the newsletter wording for the newsletter", () => {
  assert.deepEqual(statusFor("result=confirmed"), {
    eyebrow: "Newsletter",
    text: STATUS_TEXT.confirmed,
  });
  assert.equal(statusFor("result=bogus"), null);
});

test("status page never echoes an unknown app value", () => {
  for (const query of [
    "result=confirmed&list=app-open&app=%3Cb%3Eevil",
    "result=confirmed&list=app-open&app=toString",
    "result=confirmed&list=newsletter&app=automotive",
  ]) {
    const status = statusFor(query);
    assert.equal(status.text, STATUS_TEXT.confirmed, query);
    assert.equal(status.eyebrow, "Newsletter", query);
  }
});

test("build writes catalogue app names for the status page", async () => {
  const { APP_NAMES } = await import(
    new URL("dist/app-names.mjs", import.meta.url).href
  );
  assert.equal(typeof APP_NAMES, "object");
  assert.equal(APP_NAMES.automotive, "Automotive");
});

test("no third-party script is loaded by the forms or the status page", () => {
  for (const page of PAGES) {
    const html = read(page);
    for (const [, src] of html.matchAll(SCRIPT_SRC))
      assert.ok(src.startsWith("/"), `${page} loads ${src}`);
  }
});

test("all stylesheet tokens resolve from the shared foundation or the Barrels lane", () => {
  const css = read("style.css");
  const tokens = read("tokens.css");
  // The colours of an app picture are set beside the rules that use them.
  for (const [, token] of css.matchAll(CSS_VARIABLE))
    assert.ok(
      tokens.includes(`${token}:`) || css.includes(`${token}:`),
      `Missing ${token}`
    );
});

test("static modules share the reader policy and CSP permits only the required endpoints", () => {
  const policy = read("analytics-policy.js");
  assert.ok(policy.includes('"id":"barrels"'));
  assert.ok(!policy.includes('"id":"gms"'));
  const transport = read("google-analytics.js");
  assert.ok(transport.includes("dataLayer.push(arguments)"));
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  assert.ok(csp.includes("script-src 'self' https://www.googletagmanager.com"));
  assert.ok(
    allowsOrigin(
      directiveSources(csp, "connect-src"),
      "https://api.barrels.gd"
    ),
    "connect-src allows the Barrels API origin"
  );
  // GA4 measurement hits (/g/collect) go to this host; without it the homepage
  // analytics are blocked by the policy.
  assert.ok(
    allowsOrigin(
      directiveSources(csp, "connect-src"),
      "https://www.google.com"
    ),
    "connect-src allows the GA4 measurement host"
  );
  assert.ok(csp.includes("form-action 'none'"));
  assert.ok(!csp.includes("unsafe-inline"));
});

test("CSP allows the cookieless Cloudflare Web Analytics beacon the edge injects", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  assert.ok(
    allowsOrigin(
      directiveSources(csp, "script-src"),
      "https://static.cloudflareinsights.com"
    ),
    "script-src allows the beacon script"
  );
  assert.ok(
    allowsOrigin(
      directiveSources(csp, "connect-src"),
      "https://cloudflareinsights.com"
    ),
    "connect-src allows the beacon endpoint"
  );
  // The beacon posts to the same-origin path /cdn-cgi/rum.
  assert.ok(
    directiveSources(csp, "connect-src").includes("'self'"),
    "connect-src allows same-origin /cdn-cgi/rum"
  );
});

test("CSP allows Cloudflare Turnstile for scripts, frames and connections only", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  for (const name of ["script-src", "frame-src", "connect-src"])
    assert.ok(
      allowsOrigin(
        directiveSources(csp, name),
        "https://challenges.cloudflare.com"
      ),
      `${name} allows Turnstile`
    );
  const styleSources = directiveSources(csp, "style-src");
  assert.ok(styleSources.length > 0, "style-src directive is present");
  assert.ok(!styleSources.some((source) => source.includes("cloudflare")));
  assert.ok(csp.includes("default-src 'none'"));
});

test("forms send a Turnstile token only when a site key is configured", () => {
  const forms = read("forms.mjs");
  assert.ok(forms.includes('from "./turnstile-config.mjs"'));
  assert.ok(read("form-logic.mjs").includes("turnstile_token"));
  const turnstileScripts = (forms.match(URL_IN_TEXT) ?? [])
    .filter((candidate) => URL.canParse(candidate))
    .map((candidate) => new URL(candidate))
    .filter((url) => url.pathname === "/turnstile/v0/api.js");
  assert.ok(turnstileScripts.length > 0, "Turnstile script URL is present");
  for (const url of turnstileScripts) {
    assert.equal(url.protocol, "https:");
    assert.equal(url.hostname, "challenges.cloudflare.com");
  }
  assert.ok(forms.includes("render=explicit"));
  // The script is loaded from forms.mjs, never from a page.
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(!mentionsHost(html, "challenges.cloudflare.com"), page);
    assert.doesNotMatch(html, CLOUDFLARE_CHALLENGES, page);
  }
});

test("the site key is written at build time and defaults to none", () => {
  try {
    buildWith("0xTESTKEY");
    assert.equal(
      read("turnstile-config.mjs"),
      'export const TURNSTILE_SITE_KEY = "0xTESTKEY";\n'
    );
    buildWith("");
    assert.equal(
      read("turnstile-config.mjs"),
      'export const TURNSTILE_SITE_KEY = "";\n'
    );
  } finally {
    buildWith(TEST_SITE_KEY);
  }
});

test("Cloudflare Pages serves the same response headers as vercel.json", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const lines = read("_headers").split("\n");
  assert.equal(lines[0], "/*");
  // Only the API origin in the CSP differs by build (#2183).
  const origin = read("api-config.mjs").match(QUOTED)[1];
  for (const header of config.headers[0].headers) {
    const value =
      header.key === "Content-Security-Policy"
        ? cspForApi(header.value, origin)
        : header.value;
    assert.ok(
      lines.includes(`  ${header.key}: ${value}`),
      `${header.key} is missing from _headers`
    );
  }
});

test("unknown paths get a real not-found page, not the homepage", () => {
  const html = read("404.html");
  assert.match(html, NOT_FOUND_TITLE);
  assert.ok(html.includes('href="/"'), "links back to the homepage");
  assert.ok(html.includes('content="noindex"'), "kept out of search results");
});

// The store home is built from the shared app catalogue (#2475).
const {
  AREAS,
  NOTIFY_HREF,
  SELF_ID,
  assertStoreCatalogue,
  homeSoonApps,
  loadCatalogue,
  renderStore,
} = await import("./store.build.mjs");
const { ICONS, PICTURES } = await import("./icons.build.mjs");
const { versionAssets } = await import("./versions.build.mjs");
const { createDrag, isApart, packCircles, settle, step } = await import(
  "./circles.mjs"
);
const appCatalogue = await loadCatalogue();
const storeApps = appCatalogue.apps.filter((app) => app.id !== SELF_ID);
const APP_ID_ATTRIBUTE = /data-app-id="([\w-]+)"/gu;
const REDIRECT_PRODUCTS = /^\/products \/ 301$/mu;
const REDIRECT_PRODUCTS_SLASH = /^\/products\/ \/ 301$/mu;
const NO_LIVE_ERROR = /no live apps/u;
const LEAD_ERROR = /lead app/u;
const HTTPS_ERROR = /not https/u;
const TILE = /<(li|div) class="tile-item[\s\S]*?<\/\1>/gu;
const TILE_LINK = /<a class="tile [^>]*href="([^"]+)"/u;
const TILE_NAME = /<b>([^<]+)<\/b>/u;
const SOON_ENTRY =
  /<li class="soon-card" data-soon-id="([\w-]+)"[\s\S]*?<\/li>/gu;
const BAND = /<details class="band [\s\S]*?<\/details>/gu;
const tilesIn = (html) =>
  [...html.matchAll(TILE)].map(([tile]) => ({
    href: tile.match(TILE_LINK)?.[1],
    name: tile.match(TILE_NAME)?.[1],
    tile,
  }));
const FOOT_LINK = /<li data-[^>]*data-name="([^"]+)"[^>]*><a href="([^"]+)">/gu;
const footLinksIn = (html) =>
  [...html.matchAll(FOOT_LINK)].map(([, name, href]) => ({ href, name }));
const homeWith = (statuses) =>
  renderStore({
    apps: appCatalogue.apps.map((app) => ({
      ...app,
      status: statuses[app.id] ?? app.status,
      url: statuses[app.id]
        ? (app.url ?? `https://${app.id}.example`)
        : app.url,
    })),
  });

test("every live app the home page names is a tile that opens its own address", () => {
  const html = read("index.html");
  const tiles = [...tilesIn(html), ...footLinksIn(html)];
  const hrefs = tiles.map(({ href }) => href);
  for (const { app: id, path = "" } of AREAS.flatMap((area) => area.entries)) {
    const app = storeApps.find((entry) => entry.id === id);
    if (app?.status !== "live") continue;
    assert.ok(hrefs.includes(`${app.url}${path}`), `${id}${path} has a tile`);
  }
  for (const { href, name } of tiles) {
    assert.ok(name, `${href} has a name`);
    assert.ok(
      href === "/work-with-us/" ||
        storeApps.some(({ url }) => url && href.startsWith(url)),
      `${href} comes from the catalogue`
    );
  }
  assert.equal(new Set(hrefs).size, hrefs.length, "no address twice");
});

test("every coming-soon app the home page names has Notify me and no app link", () => {
  const html = read("index.html");
  const entries = [...html.matchAll(SOON_ENTRY)];
  assert.deepEqual(
    entries.map(([, id]) => id),
    SOON_APPS.map(({ id }) => id)
  );
  assert.ok(entries.length > 0, "positive control: there are entries");
  for (const [entry, id] of entries) {
    assert.ok(entry.includes(`href="${NOTIFY_HREF}"`), id);
    assert.ok(entry.includes(">Notify me<span"), `${id} Notify me label`);
    assert.equal((entry.match(/href=/gu) ?? []).length, 1, `${id} one link`);
  }
  assert.ok(html.includes('id="newsletter"'), "Notify me lands on the sign-up");
});

// Notify me (#2495). The rules live in form-logic.mjs and the markup comes from
// renderStore; both are pure, so they are tested directly. The DOM wiring in
// forms.mjs is checked by its structure here and by the browser run (not in CI).
const SOON_APPS = homeSoonApps(appCatalogue);
const OPENING_TAG = /^<[^>]+>/u;
const HIDDEN_ATTRIBUTE = /\shidden[\s>]/u;
const SCRIPT_TAG = /<script/iu;
const ABOUT_NAME = /about ([^<]+)<\/span>/u;
const EMPTY_KEY_WARNING = /NEXT_PUBLIC_TURNSTILE_SITE_KEY is empty/u;
const FORM_STATUS_FOCUS = /\.form-status:focus \{[^}]*\}/u;
const TOGGLE_LINK =
  /<a aria-controls="notify-([\w-]+)" aria-expanded="false" class="button-link button-link-quiet" data-notify-open="([\w-]+)" href="([^"]+)" id="notify-open-([\w-]+)">/gu;
const NOTIFY_FAILURES = [
  [0, "We could not reach the server. Check your connection and try again."],
  [400, "Verification failed. Please try again."],
  [404, "This app is not taking sign-ups right now. Check back later."],
  [422, "Enter a valid email address and try again."],
  [429, "Too many attempts from this connection. Wait a minute and try again."],
  [500, "We could not send this right now. Please try again later."],
];

// One form, from its opening tag to </form>.
const notifyForm = (html, id) => {
  const start = html.indexOf(
    `<form class="notify-form" data-notify-form="${id}"`
  );
  assert.ok(start >= 0, `${id} has a Notify me form`);
  return html.slice(start, html.indexOf("</form>", start) + "</form>".length);
};

test("each coming-soon app has a Notify me form with a labelled email field and named buttons", () => {
  const html = read("index.html");
  for (const app of SOON_APPS) {
    const { id } = app;
    const form = notifyForm(html, id);
    const opening = form.match(OPENING_TAG)?.[0] ?? "";
    assert.match(opening, HIDDEN_ATTRIBUTE, `${id} form starts hidden`);
    assert.ok(opening.includes(`id="notify-${id}"`), `${id} form id`);
    assert.ok(opening.includes("novalidate"), `${id} validated in JS`);
    assert.ok(
      form.includes(`<label for="notify-${id}-email">Email address</label>`),
      `${id} visible email label`
    );
    const field =
      form.match(
        new RegExp(`<input [^>]*id="notify-${id}-email"[^>]*>`, "u")
      )?.[0] ?? "";
    for (const part of [
      'type="email"',
      'name="email"',
      "required",
      'maxlength="254"',
      'autocomplete="email"',
      "data-validate",
    ])
      assert.ok(field.includes(part), `${id} field has ${part}`);
    assert.ok(
      form.includes(`id="notify-${id}-email-error"`),
      `${id} error line`
    );
    assert.ok(
      field.includes(
        `aria-describedby="notify-${id}-note notify-${id}-email-error notify-${id}-status"`
      ),
      `${id} described`
    );
    assert.ok(form.includes(`id="notify-${id}-note"`), `${id} described note`);
    // The buttons name the app, so two forms never share an accessible name.
    assert.ok(
      form.includes(
        `<button type="submit">Notify me<span class="visually-hidden"> about ${app.name}</span></button>`
      ),
      `${id} submit names the app`
    );
    assert.ok(
      form.includes(
        `<button class="button-link-quiet" data-notify-close type="button">Close<span class="visually-hidden"> notify form for ${app.name}</span></button>`
      ),
      `${id} close names the app`
    );
    assert.ok(form.includes(`id="notify-${id}-status"`), `${id} result line`);
    assert.ok(form.includes('role="status"'), `${id} result announced`);
    assert.ok(form.includes('aria-live="polite"'), `${id} polite region`);
    assert.ok(form.includes('tabindex="-1"'), `${id} result can take focus`);
    assert.ok(!form.includes("<a "), `${id} form has no link`);
  }
  const names = SOON_APPS.map(
    ({ id }) => notifyForm(html, id).match(ABOUT_NAME)?.[1]
  );
  assert.equal(
    new Set(names).size,
    SOON_APPS.length,
    "submit names are unique"
  );
});

test("each Notify me link controls its own form and starts collapsed", () => {
  const html = read("index.html");
  const links = [...html.matchAll(TOGGLE_LINK)];
  assert.equal(
    links.length,
    SOON_APPS.length,
    "one toggle per coming-soon app"
  );
  for (const [, controls, opener, href, openerId] of links) {
    assert.equal(
      controls,
      opener,
      "aria-controls names the form of the same app"
    );
    assert.equal(openerId, opener, "the link id matches its app");
    assert.equal(href, NOTIFY_HREF, "no-JS href is the newsletter anchor");
    assert.ok(
      html.includes(`id="notify-${controls}"`),
      `${controls} form exists`
    );
  }
  assert.ok(html.includes('id="newsletter"'), "the no-JS target exists");
});

test("live apps have no Notify me form", () => {
  const tiles = tilesIn(read("index.html"));
  assert.ok(tiles.length > 0, "positive control: tiles exist");
  for (const { name, tile } of tiles)
    assert.ok(!tile.includes("notify"), `${name} tile`);
});

test("Notify me markup carries no inline style, script or event handler", () => {
  const html = read("index.html");
  for (const { id } of SOON_APPS) {
    const card =
      html.match(
        new RegExp(
          `<li class="soon-card" data-soon-id="${id}"[\\s\\S]*?</li>`,
          "u"
        )
      )?.[0] ?? "";
    assert.ok(card.includes("notify-form"), `${id} card has the form`);
    assert.ok(!STYLE_ATTRIBUTE.test(card), `${id} inline style`);
    assert.ok(!EVENT_ATTRIBUTE.test(card), `${id} inline handler`);
    assert.ok(!SCRIPT_TAG.test(card), `${id} inline script`);
  }
});

// The exact CSP source tokens Notify me relies on (no substring matching: a
// lookalike host such as api.barrels.gd.example must fail).
const API_SOURCE = "https://api.barrels.gd";
const TURNSTILE_SOURCE = "https://challenges.cloudflare.com";
test("Notify me needs no new CSP host: Turnstile and the API are already the only origins", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  assert.deepEqual(directiveSources(csp, "frame-src"), [TURNSTILE_SOURCE]);
  const connect = new Set(directiveSources(csp, "connect-src"));
  assert.ok(connect.has(API_SOURCE), "connect-src allows the API origin");
  assert.ok(connect.has(TURNSTILE_SOURCE), "connect-src allows Turnstile");
  assert.ok(new Set(directiveSources(csp, "script-src")).has(TURNSTILE_SOURCE));
  for (const name of ["script-src", "frame-src", "connect-src"])
    for (const source of directiveSources(csp, name)) {
      assert.ok(!source.includes("*"), `${name} has no wildcard: ${source}`);
      // Keywords such as 'self' are not URLs; every host source must be https.
      if (!source.startsWith("'"))
        assert.equal(
          new URL(source).protocol,
          "https:",
          `${name} ${source} is https`
        );
    }
});

test("the notify route takes the app id in the path, never the address", () => {
  for (const { id } of SOON_APPS)
    assert.equal(
      notifyRoute("https://api.barrels.gd", id),
      `https://api.barrels.gd/api/v1/subscriptions/public/apps/${id}/notify`
    );
  // An id is encoded, so it cannot add a path segment or a query.
  assert.equal(
    notifyRoute("https://api.barrels.gd", "a/b?c=d"),
    "https://api.barrels.gd/api/v1/subscriptions/public/apps/a%2Fb%3Fc%3Dd/notify"
  );
});

test("the JSON body carries the address, and the token only when Turnstile is on", () => {
  const payload = { email: "person@example.com" };
  assert.deepEqual(withToken(payload, true, "tok-1"), {
    email: "person@example.com",
    turnstile_token: "tok-1",
  });
  const plain = withToken(payload, false, "");
  assert.deepEqual(plain, { email: "person@example.com" });
  assert.ok(!("turnstile_token" in plain), "no token key without Turnstile");
});

test("a 202 shows the same confirmation whatever the server's own message says", () => {
  assert.equal(
    NOTIFY_SUCCESS,
    "Check your email to confirm. Follow the link in the email to finish."
  );
  assert.equal(notifyResultText(202), NOTIFY_SUCCESS);
  // The reply body is never read for the text: an extra argument changes nothing.
  assert.equal(
    notifyResultText(202, { message: "If this address can be subscribed" }),
    NOTIFY_SUCCESS
  );
});

test("each failure status maps to its fixed sentence, and none echoes the address", () => {
  for (const [status, text] of NOTIFY_FAILURES) {
    assert.equal(notifyResultText(status), text, `status ${status}`);
    assert.notEqual(text, NOTIFY_SUCCESS, `status ${status} is not a success`);
    assert.ok(!text.includes("@"), `status ${status} carries no address`);
  }
  // Anything unexpected falls back to the generic failure, never a blank line.
  assert.equal(
    notifyResultText(418),
    "We could not send this right now. Please try again later."
  );
});

test("the result line shows a focus ring in both themes", () => {
  const css = read("style.css");
  const ring = css.match(FORM_STATUS_FOCUS)?.[0] ?? "";
  assert.ok(ring.includes("var(--barrels-focus)"), "ring uses the focus token");
  assert.ok(!ring.includes("outline: none"), "the ring is not removed");
  const { light, dark } = laneThemes();
  for (const palette of [light, dark]) {
    assert.ok(
      contrast(palette["barrels-focus"], palette["barrels-ground"]) >= 3
    );
  }
});

test("the token gate waits only when Turnstile is on and no token is held", () => {
  assert.equal(awaitingToken(true, ""), true);
  assert.equal(awaitingToken(true, "tok"), false);
  assert.equal(awaitingToken(false, ""), false);
  assert.equal(awaitingToken(false, "tok"), false);
});

test("with a site key the store renders forms; without one it renders links only", () => {
  const withKey = renderStore(appCatalogue, { notify: true });
  const withoutKey = renderStore(appCatalogue, {
    notify: false,
  });
  assert.equal(
    (withKey.match(/<form class="notify-form"/gu) ?? []).length,
    SOON_APPS.length
  );
  assert.equal(
    (withKey.match(/aria-controls="notify-/gu) ?? []).length,
    SOON_APPS.length
  );
  // Without a key: no form, no toggle attributes, and every card still links
  // to the newsletter, so no card looks like it can take an attempt it cannot send.
  assert.ok(!withoutKey.includes("notify-form"), "no form");
  assert.ok(!withoutKey.includes("data-notify-open"), "no toggle");
  assert.ok(!withoutKey.includes("aria-controls"), "no dangling aria-controls");
  assert.ok(!withoutKey.includes("aria-expanded"), "no expanded state");
  assert.equal(
    (
      withoutKey.match(
        /<a class="button-link button-link-quiet" href="#newsletter">Notify me/gu
      ) ?? []
    ).length,
    SOON_APPS.length,
    "each card links to the newsletter"
  );
});

test("the build warns, not fails, without a site key, and the keyed build warns about nothing", () => {
  try {
    const keyless = spawnSync("node", [BUILD, ""], { encoding: "utf8" });
    assert.equal(keyless.status, 0, "a keyless build still succeeds");
    assert.match(keyless.stderr, EMPTY_KEY_WARNING);
    assert.ok(
      !read("index.html").includes("notify-form"),
      "no forms in the keyless build"
    );
    const keyed = spawnSync("node", [BUILD, TEST_SITE_KEY], {
      encoding: "utf8",
    });
    assert.equal(keyed.status, 0);
    assert.ok(!keyed.stderr.includes("is empty"), "no warning with a key");
    assert.ok(
      read("index.html").includes("notify-form"),
      "forms in the keyed build"
    );
  } finally {
    buildWith(TEST_SITE_KEY);
  }
});

test("forms.mjs wires the toggle: aria-expanded, focus on open, return on close, Escape", () => {
  const forms = read("forms.mjs");
  assert.ok(forms.includes('opener.setAttribute("aria-expanded"'));
  assert.ok(forms.includes("form.hidden = !open"), "one place shows and hides");
  assert.ok(forms.includes("if (!form.hidden)"), "a second click closes");
  assert.ok(forms.includes("email.focus()"), "focus goes to the email field");
  assert.ok(forms.includes("opener.focus()"), "focus returns to the link");
  assert.ok(forms.includes("status.focus()"), "a result takes focus");
  assert.ok(forms.includes('event.key === "Escape"'), "Escape closes");
  assert.ok(
    forms.includes("event.preventDefault();"),
    "the link never navigates"
  );
  assert.ok(
    forms.includes("notifyRoute(API_ORIGIN, id)"),
    "posts to the route helper"
  );
});

test("Notify me starts its Turnstile widget on open, and only when a site key is set", () => {
  const forms = read("forms.mjs");
  assert.ok(forms.includes("if (!state.enabled || state.started) return;"));
  assert.ok(forms.includes("if (!deferred) state.start();"));
  assert.ok(forms.includes('from "./turnstile-config.mjs"'));
});

test("only catalogue apps appear: no hidden or unlisted id is in the built site", () => {
  const listed = new Set(appCatalogue.apps.map((app) => app.id));
  const hidden = Object.entries(appCatalogue.status)
    .filter(([, status]) => status === "hidden")
    .map(([id]) => id);
  assert.ok(hidden.length > 0, "positive control: hidden ids exist");
  for (const page of PAGES) {
    const html = read(page);
    for (const [, id] of html.matchAll(APP_ID_ATTRIBUTE))
      assert.ok(listed.has(id), `${page} shows unlisted ${id}`);
    for (const id of hidden)
      assert.ok(!html.includes(`data-app-id="${id}"`), `${page} hides ${id}`);
  }
});

test("the home page has a name, a search, four bands and Coming soon", () => {
  const html = read("index.html");
  assert.ok(html.includes("<h1>Apps for Grenada</h1>"));
  assert.ok(html.includes('id="store-search-input"'), "search entry");
  assert.ok(
    html.includes(
      'href="https://auth.barrels.gd/?returnTo=https://barrels.gd/">Sign in'
    )
  );
  const bands = html.match(BAND) ?? [];
  assert.equal(bands.length, 4);
  for (const [index, { title }] of AREAS.entries())
    assert.ok(bands[index].includes(`<h2>${title}<`), title);
  assert.ok(html.includes(">Coming soon</h2>"));
});

test("bands open without a script, one at a time, the first one open", () => {
  const bands = read("index.html").match(BAND) ?? [];
  for (const [index, band] of bands.entries()) {
    const opening = band.slice(0, band.indexOf(">") + 1);
    assert.ok(opening.includes('name="band"'), "bands share a name");
    assert.equal(opening.includes(" open>"), index === 0);
    assert.ok(band.includes("<summary>"), "a native summary opens it");
  }
});

test("an app moves by itself when its status changes in the catalogue", () => {
  const soonIds = (html) => [...html.matchAll(SOON_ENTRY)].map(([, id]) => id);
  const names = (html) => tilesIn(html).map(({ name }) => name);
  assert.ok(soonIds(homeWith({})).includes("janitor"));
  const opened = homeWith({ janitor: "live" });
  assert.ok(!soonIds(opened).includes("janitor"), "no circle once live");
  assert.ok(names(opened).includes("Janitor"), "a tile once live");
  const removed = homeWith({ games: "hidden", janitor: "hidden" });
  assert.ok(!soonIds(removed).includes("janitor"));
  assert.ok(!names(removed).includes("Games"), "a hidden app has no tile");
});

test("Learn is open: a tile in everyday life, and no Notify me", () => {
  const html = read("index.html");
  const band = html.match(BAND)?.[1] ?? "";
  assert.ok(
    tilesIn(band).some(({ href }) => href === "https://learn.barrels.gd")
  );
  assert.ok(!html.includes('data-soon-id="education"'));
});

test("pages of an app show only while that app is live", () => {
  const path = 'href="https://events.barrels.gd/dash/events"';
  assert.ok(homeWith({}).includes(path), "positive control");
  assert.ok(!homeWith({ events: "soon" }).includes(path));
});

test("the travel band says who owns the service, and staff get one sign-in link", () => {
  const html = read("index.html");
  const band = html.match(BAND)?.[2] ?? "";
  assert.ok(
    band.includes(
      "These services belong to the Grenada Airports Authority. Barrels Grenada makes the software."
    )
  );
  assert.deepEqual(
    footLinksIn(band).map(({ name }) => name),
    ["Airports Authority", "Airport staff"]
  );
  assert.equal(footLinksIn(html).length, 2, "no other band has these links");
  assert.ok(band.includes('href="https://account.barrels.gd/apps"'));
});

const pointer = (values) => ({
  button: 0,
  buttons: 1,
  clientX: 0,
  clientY: 0,
  pointerId: 1,
  ...values,
});

test("a dragged circle is let go even when the release is never heard", () => {
  const drag = createDrag();
  const circle = { held: false, x: 50, y: 50 };
  assert.ok(drag.start(circle, pointer({})));
  assert.ok(drag.move(pointer({ clientX: 40 })));
  assert.deepEqual([circle.held, circle.x], [true, 90]);

  assert.ok(drag.move(pointer({ buttons: 0, clientX: 200 })), "drawn again");
  assert.deepEqual([circle.held, circle.x], [false, 90], "does not follow");
  assert.ok(!drag.active());

  const other = { held: false, x: 10, y: 10 };
  drag.start(circle, pointer({}));
  drag.move(pointer({ clientX: 40 }));
  drag.start(other, pointer({ pointerId: 2 }));
  assert.ok(!circle.held, "a new press ends the older one");
  assert.ok(!drag.release(pointer({})), "the old pointer is no longer known");
  drag.release(pointer({ pointerId: 2 }));
  assert.ok(!drag.active());
});

test("only the main button drags, and only the click of a drag picks nothing", () => {
  const drag = createDrag();
  const circle = { held: false, x: 50, y: 50 };
  assert.ok(!drag.start(circle, pointer({ button: 2, buttons: 2 })));
  assert.ok(!drag.move(pointer({ buttons: 2, clientX: 40 })));

  const pull = () => {
    drag.start(circle, pointer({}));
    drag.move(pointer({ clientX: 40 }));
    drag.release(pointer({}));
  };
  pull();
  assert.ok(drag.endedBy({ detail: 1 }), "the click that ends the drag");
  assert.ok(!drag.endedBy({ detail: 1 }), "the next click picks");
  pull();
  assert.ok(!drag.endedBy({ detail: 0 }), "Enter picks after a drag");

  drag.start(circle, pointer({}));
  drag.move(pointer({ clientX: 5 }));
  drag.release(pointer({}));
  assert.ok(!drag.endedBy({ detail: 1 }), "a tap that slips is a tap");
});

test("every size has its own band layout, and a last row is always full", () => {
  const rules = cssRules(read("home.css"));
  const across = (list) => declarations(list, ".tiles")["--across"];
  const columns = (list) =>
    declarations(list, ".band-body:has(> .is-lead)")["grid-template-columns"];
  const tablet = mediaRules(rules, "(min-width: 40rem)");
  const desktop = mediaRules(rules, "(min-width: 64rem)");
  assert.equal(across(rules), "2");
  assert.ok(columns(tablet), "the picture stands beside the tiles on a tablet");
  assert.notEqual(columns(tablet), columns(desktop));
  assert.ok(
    declarations(rules, ".tiles .tile-item").flex.startsWith("1 0 "),
    "tiles grow to fill their row"
  );
});

test("a catalogue with nothing coming soon has no Coming soon section", () => {
  const statuses = Object.fromEntries(
    SOON_APPS.map(({ id }) => [id, "hidden"])
  );
  assert.ok(!homeWith(statuses).includes('id="coming-soon"'));
});

test("every entry has an icon that exists, a tone with colours, and a line", () => {
  const css = read("style.css");
  for (const entry of AREAS.flatMap((area) => area.entries)) {
    const label = entry.name ?? entry.app;
    assert.ok(ICONS[entry.icon], `${label} icon`);
    assert.ok(css.includes(`.${entry.tone} {`), `${label} tone`);
    assert.ok(entry.line.length > 0, `${label} line`);
    if (entry.picture) assert.ok(PICTURES[entry.picture], `${label} picture`);
    if (entry.app && appCatalogue.status[entry.app] !== "hidden")
      assert.ok(
        storeApps.some(({ id }) => id === entry.app),
        `${entry.app} is a catalogue id`
      );
  }
});

test("the build refuses a catalogue with no live apps, no lead app or a non-https url", () => {
  const lead = appCatalogue.apps.find((app) => app.id === "weather");
  assert.doesNotThrow(() => assertStoreCatalogue(appCatalogue));
  assert.throws(
    () =>
      assertStoreCatalogue({
        apps: appCatalogue.apps.filter((app) => app.status !== "live"),
      }),
    NO_LIVE_ERROR
  );
  assert.throws(
    () =>
      assertStoreCatalogue({
        apps: appCatalogue.apps.filter((app) => app.id !== "weather"),
      }),
    LEAD_ERROR
  );
  assert.throws(
    () =>
      assertStoreCatalogue({
        apps: [
          ...appCatalogue.apps,
          { ...lead, id: "events", url: "http://events.example" },
        ],
      }),
    HTTPS_ERROR
  );
});

test("search finds every tile and every coming-soon app by name and by line", () => {
  const html = read("index.html");
  const items = [...html.matchAll(/data-search="([^"]+)"/gu)];
  assert.equal(
    items.length,
    tilesIn(html).length + footLinksIn(html).length + SOON_APPS.length
  );
  assert.ok(items.some(([, text]) => text.startsWith("airports authority")));
  assert.ok(items.some(([, text]) => text.includes("credit book")));
  assert.ok(html.includes("data-search-results hidden"), "results start shut");
});

test("a search result shows the app's icon, never a lead tile's picture", () => {
  // One piece per app that search can find, the lead tiles included.
  const pieces = read("index.html").split('data-search="').slice(1);
  const lead = pieces.filter((piece) =>
    piece.slice(0, piece.indexOf("</li>")).includes('class="picture')
  );
  assert.ok(lead.length > 0, "a lead tile can be found by search");
  for (const piece of pieces) {
    const icons = piece
      .slice(0, piece.indexOf("</li>"))
      .match(/<svg[^>]* class="glyph"/gu);
    assert.equal(icons?.length, 1, piece.slice(0, 40));
  }
  const script = read("store.mjs");
  assert.ok(script.includes('item.querySelector("svg.glyph")'));
  assert.ok(!script.includes('querySelector("svg")'), "the first svg is used");
});

// Every pair apart and every circle inside, with a pixel for rounding.
const assertPacked = (circles, width, height, label) => {
  assert.ok(isApart(circles), `${label}: apart`);
  for (const { x, y, r } of circles) {
    assert.ok(x - r >= -1 && x + r <= width + 1, `${label}: inside sideways`);
    assert.ok(y - r >= -1 && y + r <= height + 1, `${label}: inside upwards`);
  }
};
const POOLS = [
  [300, 400],
  [366, 400],
  [460, 416],
  [800, 416],
];

test("the circles rest apart and inside, on every width and for one to nine apps", () => {
  for (const [width, height] of POOLS)
    for (let count = 1; count <= 9; count++) {
      const weights = Array.from({ length: count }, (_, i) => 1 + (i % 3) / 10);
      const circles = packCircles(weights, width, height);
      assertPacked(circles, width, height, `${count} in ${width}px`);
      // All of them together move less than a pixel: nothing to see.
      assert.ok(step(circles, width, height) < 1, `${count} are at rest`);
    }
});

test("a held circle stays under the finger, and the circles part again after it", () => {
  for (const [width, height] of POOLS) {
    const circles = packCircles([1.2, 1, 1.1, 1, 1], width, height);
    for (const [index, circle] of circles.entries())
      for (const [across, down] of [
        [0, 0],
        [0.5, 0.5],
        [1, 0.3],
        [0.2, 1],
      ]) {
        const spot = [width * across, height * down];
        circle.held = true;
        for (let count = 0; count < 30; count++) {
          [circle.x, circle.y] = spot;
          step(circles, width, height);
        }
        circle.held = false;
        settle(circles, width, height);
        assertPacked(circles, width, height, `circle ${index} at ${spot}`);
      }
  }
});

test("home page motion stops for reduced motion", () => {
  const reduced = mediaRules(
    cssRules(read("home.css")),
    "(prefers-reduced-motion: reduce)"
  );
  assert.equal(declarations(reduced, ".home *").transition, "none !important");
  assert.ok(
    read("store.mjs").includes("(prefers-reduced-motion: reduce)"),
    "the circles jump to their place"
  );
});

test("old products address redirects to the store home", () => {
  const redirects = read("_redirects");
  assert.match(redirects, REDIRECT_PRODUCTS);
  assert.match(redirects, REDIRECT_PRODUCTS_SLASH);
  assert.ok(
    !existsSync(new URL("./dist/products/index.html", import.meta.url))
  );
});

const WORK_WITH_US_LLMS = /\(https:\/\/barrels\.gd\/work-with-us\/\)/u;
const WORK_WITH_US_SITEMAP =
  /<loc>https:\/\/barrels\.gd\/work-with-us\/<\/loc>/u;
const SIGNUP_ACTION =
  /class="button-link"\s+href="https:\/\/bookings\.barrels\.gd\/studio\/signup"\s*>Start taking bookings/u;
test("the business sections lead with self-serve bookings signup (#3348)", () => {
  const band = read("index.html").match(BAND)?.[3] ?? "";
  const [first] = tilesIn(band);
  assert.equal(first.name, "Start taking bookings");
  assert.equal(first.href, "https://bookings.barrels.gd/studio/signup");
  const html = read("work-with-us/index.html");
  assert.match(html, SIGNUP_ACTION, "primary signup action");
  const at = html.indexOf('id="business-title"');
  assert.ok(at > 0, "business section");
  assert.ok(
    html.slice(at, html.indexOf("</section>", at)).includes("studio/signup"),
    "signup sits in the business section"
  );
  assert.match(
    read("llms.txt"),
    WORK_WITH_US_LLMS,
    "llms.txt still lists work with us"
  );
  assert.match(read("sitemap.xml"), WORK_WITH_US_SITEMAP);
});
test("every page links to work with us and the services page on every page", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(html.includes('href="/services/"'), `${page} links services`);
    assert.ok(
      html.includes('href="/work-with-us/"'),
      `${page} links work with us`
    );
    assert.ok(!html.includes('href="/products/"'), `${page} old products link`);
  }
});

const BUBBLE = /<a class="bubble \w+" href="([^"]+)"/gu;
test("each bubble on work with us opens a group that exists, or contact", () => {
  const services = read("services/index.html");
  const links = [...read("work-with-us/index.html").matchAll(BUBBLE)].map(
    ([, href]) => href
  );
  assert.equal(links.length, 7);
  assert.equal(links.at(-1), "/contact/");
  for (const href of links.slice(0, -1)) {
    const [page, id] = href.split("#");
    assert.equal(page, "/services/");
    assert.ok(services.includes(`<h2 id="${id}">`), href);
  }
});

test("only the home page names a client by brand (Babydoll, owner-approved)", () => {
  for (const page of PAGES)
    assert.equal(
      BABYDOLL_NAME.test(read(page)),
      page === "index.html",
      `${page} client naming`
    );
});

// Parse every JSON-LD block; a syntax error fails the test.
const JSON_LD = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/gu;
const jsonLd = (page) =>
  [...read(page).matchAll(JSON_LD)].map(([, body]) => JSON.parse(body));

test("structured data parses and describes the company and services", () => {
  const [home] = jsonLd("work-with-us/index.html");
  const graph = home["@graph"];
  const org = graph.find(
    (node) => node["@id"] === "https://barrels.gd/#organization"
  );
  assert.deepEqual([...org["@type"]].sort(), [
    "Organization",
    "ProfessionalService",
  ]);
  assert.equal(org.name, "Barrels Grenada");
  assert.equal(org.url, "https://barrels.gd/");
  assert.equal(org.areaServed.name, "Grenada");
  // Never invent contact details: none may appear in the data.
  const text = JSON.stringify(graph);
  assert.ok(!CONTACT_FIELD.test(text), "no contact or address fields");
  const [catalog] = jsonLd("services/index.html");
  assert.equal(catalog["@type"], "OfferCatalog");
  const names = catalog.itemListElement.map((offer) => offer.itemOffered.name);
  assert.deepEqual(names, [...EXPECTED_SERVICES]);
});

test("titles and descriptions are unique and every page sets Open Graph and Twitter tags", () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const page of PAGES) {
    const html = read(page);
    if (html.includes('content="noindex"')) continue;
    const title = html.match(TITLE_TAG)?.[1];
    const description = html.match(DESCRIPTION_TAG)?.[1];
    assert.ok(!titles.has(title), `${page} title is unique`);
    assert.ok(!descriptions.has(description), `${page} description is unique`);
    titles.add(title);
    descriptions.add(description);
    assert.ok(
      description.length <= 170,
      `${page} description fits a search snippet`
    );
    for (const tag of [
      'property="og:title"',
      'property="og:description"',
      'property="og:url"',
      'property="og:site_name"',
      'name="twitter:card"',
      'name="twitter:title"',
      'name="twitter:description"',
    ])
      assert.ok(html.includes(tag), `${page} has ${tag}`);
    assert.ok(!html.includes("og:image"), `${page} has no invented image`);
  }
});

test("headings never skip a level, and links say where they go", () => {
  for (const page of PAGES) {
    const levels = [...read(page).matchAll(/<h([1-6])[\s>]/gu)].map(
      ([, level]) => Number(level)
    );
    for (let i = 1; i < levels.length; i++)
      assert.ok(
        levels[i] <= levels[i - 1] + 1,
        `${page} heading level ${levels[i]} after ${levels[i - 1]}`
      );
    assert.doesNotMatch(read(page), VAGUE_LINK, `${page} vague link text`);
  }
});

test("every panel sets its own text colour (known .package regression)", () => {
  const css = read("style.css");
  const card = css.match(CARD_RULE)?.[0];
  assert.ok(card, ".card rule exists");
  assert.match(card, TEXT_PRIMARY_DECL);
  assert.match(card, PANEL_BG_DECL);
});

// WCAG 2.x contrast. Pairs are Barrels lane token names (barrels.css, appended
// to tokens.css); each rule states the minimum (4.5 for body-size text, 3 for
// large text, focus rings and field borders). Every pair is checked in the
// light theme and in the dark theme.
const TOKEN_VALUE = /--([\w-]+):\s*(#[0-9a-f]{6});/giu;
const TOKEN_ALIAS = /--(barrels-[\w-]+): var\(--(barrels-[\w-]+)\);/gu;
const DARK_BLOCK =
  /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\.barrels-theme\) \{([\s\S]*?)\}\s*\}/u;
const LANE_BLOCK =
  /\/\* Barrels lane tokens[\s\S]*?\*\/\s*:root \{([\s\S]*?)\}/u;
const srgbChannel = (value) => {
  const channel = value / 255;
  return channel <= 0.039_28
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((index) =>
    srgbChannel(Number.parseInt(hex.slice(index, index + 2), 16))
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};
const hexTokens = (block) =>
  Object.fromEntries(
    [...block.matchAll(TOKEN_VALUE)].map(([, name, value]) => [
      name,
      value.toLowerCase(),
    ])
  );
// The lane's light tokens, and the dark theme: light values overridden by the
// prefers-color-scheme block.
const laneThemes = () => {
  const tokens = read("tokens.css");
  const lightBlock = tokens.match(LANE_BLOCK)?.[1] ?? "";
  const aliases = [...lightBlock.matchAll(TOKEN_ALIAS)];
  const legacyColors = (block) => {
    const roles = hexTokens(block);
    const base = hexTokens(lightBlock);
    for (const [, role, target] of block.matchAll(TOKEN_ALIAS)) {
      if (target.startsWith("barrels-dark-")) {
        roles[role] = base[target];
      }
    }
    return Object.fromEntries(
      aliases
        .filter(([, , role]) => role.startsWith("barrels-color-"))
        .filter(([, , role]) => Object.hasOwn(roles, role))
        .map(([, alias, role]) => [alias, roles[role]])
    );
  };
  const light = legacyColors(lightBlock);
  const darkOverrides = legacyColors(tokens.match(DARK_BLOCK)?.[1] ?? "");
  return { light, dark: { ...light, ...darkOverrides }, darkOverrides };
};

test("the Barrels lane has a light palette and device dark overrides", () => {
  const { light, darkOverrides } = laneThemes();
  assert.equal(Object.keys(light).length, 22);
  for (const name of [
    "ground",
    "ink",
    "muted",
    "mist",
    "line",
    "field-line",
    "blue",
    "blue-hover",
    "on-blue",
    "link",
    "focus",
    "positive",
    "negative",
  ]) {
    assert.ok(darkOverrides[`barrels-${name}`], `${name} has a dark value`);
  }
  const tokens = read("tokens.css");
  assert.ok(tokens.includes('--barrels-font-family-sans: "Manrope",'));
  assert.ok(tokens.includes("--barrels-font-weight-heading: 800;"));
  assert.ok(tokens.includes("--barrels-letter-spacing-wordmark: -0.045em;"));
});

test("the shared source defines every legacy name as an alias to a role", () => {
  const source = readFileSync(BARRELS_STYLES, "utf8");
  assert.doesNotMatch(source, RETIRED_MARK_ROLE);
  const light = source.match(LANE_BLOCK)?.[1] ?? "";
  const aliases = [...light.matchAll(TOKEN_ALIAS)];
  const roles = [...light.matchAll(/--(barrels-[\w-]+): (?!var\()[^;]+;/gu)]
    .map(([, name]) => name)
    .filter((name) => !name.startsWith("barrels-dark-"));

  assert.equal(aliases.length, 33);
  const greenRoles = ["barrels-color-green", "barrels-color-on-green"];
  assert.deepEqual(
    [...aliases.map(([, , role]) => role), ...greenRoles].sort(),
    roles.sort()
  );
  for (const [, alias] of aliases) {
    assert.equal(source.split(`--${alias}:`).length, 2, alias);
  }
});

test("the build appends the shared Barrels stylesheet once after the foundation", () => {
  const source = readFileSync(BARRELS_STYLES, "utf8");
  const tokens = read("tokens.css");
  assert.ok(tokens.endsWith(source));
  const [foundation, tail] = tokens.split(source);
  assert.equal(tail, "");
  assert.ok(foundation.includes("--brand-primary:"));
  assert.ok(!foundation.includes("--barrels-"));
});

test("light is the default and dark follows the device", () => {
  const tokens = read("tokens.css");
  assert.match(tokens, DARK_BLOCK, "dark values sit in a device media query");
  assert.ok(
    !tokens.includes("prefers-color-scheme: light"),
    "light needs no media query: it is the default"
  );
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(
      html.includes('<meta content="light dark" name="color-scheme">'),
      `${page} declares both colour schemes, light first`
    );
    assert.ok(!html.includes('<meta content="dark" name="color-scheme">'));
  }
});

test("text and focus pairs meet WCAG AA in the light and the dark theme", () => {
  const themes = laneThemes();
  const pairs = [
    ["page text", "barrels-ink", "barrels-ground", 4.5],
    ["lead, notes, hints and footer", "barrels-muted", "barrels-ground", 4.5],
    ["eyebrow and body links", "barrels-link", "barrels-ground", 4.5],
    ["main button label", "barrels-on-blue", "barrels-blue", 4.5],
    ["main button hover", "barrels-on-blue", "barrels-blue-hover", 4.5],
    ["quiet button text", "barrels-ink", "barrels-ground", 4.5],
    ["quiet button hover", "barrels-ink", "barrels-mist", 4.5],
    ["panel heading and chip text", "barrels-ink", "barrels-mist", 4.5],
    ["panel description", "barrels-muted", "barrels-mist", 4.5],
    ["panel link", "barrels-link", "barrels-mist", 4.5],
    ["live status pill", "barrels-on-blue", "barrels-blue", 4.5],
    ["coming-soon status pill", "barrels-ink", "barrels-ground", 4.5],
    ["privacy accept button", "barrels-ground", "barrels-ink", 4.5],
    ["privacy bar link", "barrels-link", "barrels-ground", 4.5],
    ["page focus ring", "barrels-focus", "barrels-ground", 3],
    ["panel focus ring", "barrels-focus", "barrels-mist", 3],
    ["form field border", "barrels-field-line", "barrels-ground", 3],
    ["field invalid border", "barrels-negative", "barrels-ground", 3],
    ["error rule", "barrels-negative", "barrels-ground", 3],
    ["success rule", "barrels-positive", "barrels-ground", 3],
    // Home page tones: each fill has its own text colour in both themes.
    ["yellow band and tile text", "barrels-print", "barrels-sun", 4.5],
    ["coral band and tile text", "barrels-coral-print", "barrels-coral", 4.5],
    ["sky tile and panel text", "barrels-sky-print", "barrels-sky", 4.5],
    ["blue band and tile text", "barrels-paper", "barrels-deep", 4.5],
    ["black tile text", "barrels-paper", "barrels-night", 4.5],
    ["white tile text", "barrels-print", "barrels-paper", 4.5],
    ["chosen circle text", "barrels-sky-print", "barrels-paper", 4.5],
  ];
  for (const theme of ["light", "dark"]) {
    const tokens = themes[theme];
    for (const [label, foreground, background, minimum] of pairs) {
      assert.ok(tokens[foreground], `${theme}: ${foreground} is defined`);
      assert.ok(tokens[background], `${theme}: ${background} is defined`);
      const ratio = contrast(tokens[foreground], tokens[background]);
      assert.ok(
        ratio >= minimum,
        `${theme} ${label}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1, needs ${minimum}:1`
      );
    }
  }
  // Positive controls: the contrast function separates light from dark, and
  // rejects a low-contrast pair.
  assert.ok(contrast("#ffffff", "#000000") > 15);
  assert.ok(
    contrast("#ffffff", "#aaaaaa") < 4.5,
    "white on light grey is too low for a button label"
  );
});

test("sitemap lists exactly the indexable pages and robots.txt points to it", () => {
  const sitemap = read("sitemap.xml");
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map(
    ([, url]) => url
  );
  assert.deepEqual(locs, [
    "https://barrels.gd/",
    "https://barrels.gd/services/",
    "https://barrels.gd/work-with-us/",
    "https://barrels.gd/contact/",
    "https://barrels.gd/terms/",
    "https://barrels.gd/privacy/",
    "https://barrels.gd/privacy/subprocessors/",
  ]);
  assert.ok(
    !sitemap.includes("subscribe"),
    "subscription status page is not listed"
  );
  assert.ok(!sitemap.includes("404"), "not-found page is not listed");
  assert.equal(
    read("robots.txt").includes("Sitemap: https://barrels.gd/sitemap.xml"),
    true
  );
});

test("llms.txt maps the indexable pages, live products and services from the pages themselves", () => {
  const llms = read("llms.txt");
  assert.ok(llms.startsWith("# Barrels Grenada\n\n> "), "llmstxt.org header");
  const links = [...llms.matchAll(/\]\((https:\/\/[^)]+)\)/gu)].map(
    ([, url]) => url
  );
  const sitemap = [
    ...read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/gu),
  ].map(([, url]) => url);
  for (const url of sitemap) assert.ok(links.includes(url), `${url} listed`);
  for (const host of ["events", "bookings", "signal", "elections"])
    assert.ok(links.includes(`https://${host}.barrels.gd`), `${host} listed`);
  assert.ok(!llms.includes("subscribe"), "noindex pages stay out");
  const services = [
    ...read("services/index.html").matchAll(
      /"@type": "Service", "name": "([^"]+)"/gu
    ),
  ].map(([, name]) => name);
  assert.ok(services.length > 0);
  for (const name of services) assert.ok(llms.includes(`- ${name}: `), name);
  const soon = llms.match(COMING_SOON_LINE)?.[1] ?? "";
  for (const { name } of SOON_APPS)
    assert.ok(soon.includes(name), `${name} is named, as on the home page`);
  assert.ok(!soon.includes("http"), "coming-soon products have no link");
  assert.doesNotMatch(llms, OVERCLAIM);
  assert.doesNotMatch(llms, BABYDOLL_NAME, "llms.txt names no client");
});

test("every indexable page has a title, description and its own barrels.gd canonical", () => {
  for (const page of PAGES) {
    const html = read(page);
    if (html.includes('content="noindex"')) continue;
    assert.match(html, TITLE_TAG_PRESENT, `${page} title`);
    assert.match(html, DESCRIPTION_TAG_LONG, `${page} description`);
    const canonical = html.match(CANONICAL_LINK)?.[1];
    assert.ok(
      canonical?.startsWith("https://barrels.gd/"),
      `${page} canonical ${canonical}`
    );
  }
});

// Module-level patterns for the review checks below.
const CSS_RULE = /([^{}]+)\{([^{}]*)\}/gu;
const CLASS_SELECTOR = /\.[\w-]+/gu;
const TYPE_SELECTOR = /(?:^|\s)[a-z][\w-]*/giu;

// Specificity as classes times 10 plus type selectors (enough for these rules).
const specificity = (selector) =>
  (selector.match(CLASS_SELECTOR) ?? []).length * 10 +
  (selector.match(TYPE_SELECTOR) ?? []).length;

test("the live and coming-soon pills win the cascade over the panel paragraph rule", () => {
  const css = read("style.css");
  const rules = [...css.matchAll(CSS_RULE)].map(([, selector, body]) => ({
    selector: selector.trim(),
    body,
  }));
  const panelText = rules.find((rule) => rule.selector === ".card p");
  assert.ok(panelText, ".card p rule exists");
  assert.ok(panelText.body.includes("var(--barrels-muted)"));
  for (const [name, colour] of [
    [".card .status-live", "var(--barrels-on-blue)"],
    [".card .status-soon", "var(--barrels-ink)"],
  ]) {
    const pill = rules.find((rule) => rule.selector === name);
    assert.ok(pill, `${name} rule exists`);
    assert.ok(pill.body.includes(`color: ${colour}`), `${name} sets ${colour}`);
    assert.ok(
      specificity(pill.selector) > specificity(panelText.selector),
      `${name} (${specificity(pill.selector)}) must beat .card p (${specificity(panelText.selector)})`
    );
  }
});

test("the work with us page does not repeat the services, and its JSON-LD keeps their order", () => {
  const visible = read("work-with-us/index.html").split("<main")[1];
  for (const name of EXPECTED_SERVICES)
    assert.ok(!visible.includes(name.replace(PARENTHETICAL, "")), name);
  const [homeGraph] = jsonLd("work-with-us/index.html");
  const org = homeGraph["@graph"].find(
    (node) => node["@id"] === "https://barrels.gd/#organization"
  );
  assert.deepEqual(
    org.makesOffer.map((offer) => offer.itemOffered.name),
    EXPECTED_SERVICES,
    "home JSON-LD follows the services order"
  );
});

test("the services page JSON-LD provider names and links the organisation on its own", () => {
  const [catalog] = jsonLd("services/index.html");
  assert.equal(catalog.provider.name, "Barrels Grenada");
  assert.equal(catalog.provider.url, "https://barrels.gd/");
});

test("noindex is found in either attribute order and any case, and only there", () => {
  for (const tag of [
    '<meta content="noindex" name="robots">',
    '<meta name="robots" content="noindex">',
    '<meta NAME="Robots" CONTENT="NoIndex, nofollow">',
    "<meta content='noindex' name='robots'>",
  ])
    assert.ok(NOINDEX_ROBOTS.test(tag), `detects ${tag}`);
  for (const tag of [
    '<meta name="robots" content="index, follow">',
    '<meta name="description" content="noindex is not a robots tag">',
  ])
    assert.ok(!NOINDEX_ROBOTS.test(tag), `ignores ${tag}`);
});

test("the CSP lets the site load its own favicon and images", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  // The favicon is an image request: img-src must allow the same origin.
  assert.ok(
    directiveSources(csp, "img-src").includes("'self'"),
    "img-src allows 'self' so /favicon.ico loads"
  );
});

test("the CSP lets GA4 load its pixel images from Google Tag Manager (#3020)", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  const img = directiveSources(csp, "img-src");
  for (const origin of [
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
  ]) {
    assert.ok(img.includes(origin), `img-src allows ${origin}`);
  }
});

test("every page links the favicon, and the built site ships it as an ICO", () => {
  for (const page of PAGES) {
    assert.ok(
      read(page).includes('<link href="/favicon.ico" rel="icon" sizes="any">'),
      `${page} links /favicon.ico`
    );
  }
  const icon = readFileSync(new URL("./dist/favicon.ico", import.meta.url));
  assert.deepEqual([...icon.subarray(0, 6)], [0, 0, 1, 0, 3, 0]);
  for (const [index, size] of [16, 32, 48].entries()) {
    const entry = 6 + 16 * index;
    assert.deepEqual([...icon.subarray(entry, entry + 2)], [size, size]);
    const image = icon.readUInt32LE(entry + 12);
    assert.equal(icon.readUInt32BE(image + 16), size);
    assert.equal(icon.readUInt32BE(image + 20), size);
  }
});

// Brand foundation (#2475): the cask mark, the lockup, the icons and Manrope.
const BRAND_SVGS = [
  "favicon.svg",
  "brand/mark.svg",
  "brand/mark-dark.svg",
  "brand/mark-white.svg",
  "brand/lockup.svg",
  "brand/lockup-dark.svg",
  "brand/app-icon.svg",
];
const SVG_ACTIVE_CONTENT =
  /<(?:script|style|foreignObject|image|use)\b|\sstyle=|\son[a-z]+=|href=/iu;
const SVG_PATH = /<path fill="([^"]+)" d="([^"]+)"\s*\/>/gu;
const SITE_HEADER =
  /<header class="site-header shared-header">[\s\S]*?<\/header>/u;
const INLINE_MARK = /<svg [^>]*class="brand-mark"[^>]*>[\s\S]*?<\/svg>/gu;
const WORDMARK_RULE =
  /\.wordmark \{[^}]*font-weight: var\(--barrels-weight-heading\);[^}]*letter-spacing: var\(--barrels-tracking-wordmark\);/u;
const pathsOf = (svg) =>
  [...svg.matchAll(SVG_PATH)].map(([, fill, d]) => ({ d, fill }));

test("the built site ships the logo files, each a self-contained SVG", () => {
  for (const file of BRAND_SVGS) {
    const svg = read(file);
    assert.ok(
      svg.startsWith("<svg") &&
        svg.includes('xmlns="http://www.w3.org/2000/svg"'),
      `${file} is an SVG`
    );
    // The CSP (style-src 'self', default-src 'none') also applies to an SVG
    // opened on its own, so the files carry no style, script or reference.
    assert.doesNotMatch(svg, SVG_ACTIVE_CONTENT, `${file} active content`);
    // No live text: the word is outlined, so no font is needed to draw it.
    assert.ok(!svg.includes("<text"), `${file} has no live text`);
  }
});

test("published cask artwork agrees with the shared paths and palette", async () => {
  const { BARRELS_CASK_PATHS } = await loadSharedHeader();
  // SVG files cannot read the stylesheet, so their copy must match its tokens.
  const tokens = read("tokens.css");
  for (const [index, name] of ["coral", "sun", "green"].entries()) {
    const values = [
      ...tokens.matchAll(
        new RegExp(`--barrels-color-${name}:\\s*(#[0-9a-f]{6});`, "gu")
      ),
    ].map(([, value]) => value);
    assert.ok(values.length > 0, `${name} token`);
    for (const value of values)
      assert.equal(BARRELS_CASK_PATHS[index].fill, value, name);
  }
  for (const file of BRAND_SVGS) {
    const expected =
      file === "brand/mark-white.svg"
        ? BARRELS_CASK_PATHS.map(({ d }) => ({ d, fill: "#ffffff" }))
        : BARRELS_CASK_PATHS;
    const paths = pathsOf(read(file));
    assert.deepEqual(paths.slice(0, 3), expected, file);
    assert.equal(paths.length, file.includes("lockup") ? 4 : 3, file);
  }
  assert.equal(read("favicon.svg"), read("brand/mark.svg"));
  assert.equal(read("brand/mark-dark.svg"), read("brand/mark.svg"));
  for (const [file, fill] of [
    ["brand/lockup.svg", "#111111"],
    ["brand/lockup-dark.svg", "#ffffff"],
  ]) {
    const svg = read(file);
    assert.ok(svg.includes('viewBox="0 0 179 48"'), file);
    assert.ok(svg.includes('transform="translate(-6 0)"'), file);
    assert.equal(pathsOf(svg)[3].fill, fill, file);
  }
  const icon = read("brand/app-icon.svg");
  assert.ok(icon.includes('<rect width="48" height="48" fill="#0d0d0f"/>'));
  assert.ok(icon.includes('transform="translate(8.16 8.16) scale(.66)"'));
});

test("every page links the SVG favicon and the touch icon, and both ship", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(
      html.includes(
        '<link href="/favicon.svg" rel="icon" type="image/svg+xml">'
      ),
      `${page} links /favicon.svg`
    );
    assert.ok(
      html.includes(
        '<link href="/apple-touch-icon.png" rel="apple-touch-icon">'
      ),
      `${page} links the touch icon`
    );
  }
  const png = readFileSync(
    new URL("./dist/apple-touch-icon.png", import.meta.url)
  );
  // PNG signature, then the IHDR width and height: 180 by 180.
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(png.readUInt32BE(16), 180);
  assert.equal(png.readUInt32BE(20), 180);
});

test("Manrope is self-hosted: one local file, allowed by the CSP, no font host", () => {
  const css = read("style.css");
  assert.ok(css.includes('font-family: "Manrope";'));
  assert.ok(css.includes('src: url("/fonts/manrope-latin-wght.woff2")'));
  assert.ok(css.includes("font-display: swap;"));
  assert.ok(css.includes("font-family: var(--barrels-font-sans);"));
  const font = readFileSync(
    new URL("./dist/fonts/manrope-latin-wght.woff2", import.meta.url)
  );
  // WOFF2 signature "wOF2".
  assert.equal(font.subarray(0, 4).toString("latin1"), "wOF2");
  assert.ok(
    read("fonts/manrope-LICENSE.txt").includes("SIL Open Font License")
  );
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const csp = config.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  ).value;
  assert.deepEqual(
    directiveSources(csp, "font-src"),
    ["'self'"],
    "fonts load from this site only"
  );
  assert.deepEqual(directiveSources(csp, "style-src"), ["'self'"]);
  for (const text of [css, ...PAGES.map((page) => read(page))])
    for (const host of ["fonts.googleapis.com", "fonts.gstatic.com"])
      assert.ok(!mentionsHost(text, host), `no font host ${host}`);
  for (const page of PAGES)
    assert.ok(
      read(page).includes('href="/fonts/manrope-latin-wght.woff2"'),
      `${page} preloads the font`
    );
});

// Layout shift (#2312): content that arrives late must not move the text around
// it. Every <img> must declare its size. The site has no <img> today: the logo
// and the app tiles are inline SVG. Zero images is therefore the expected count,
// and the check passes because nothing lacks a size, not because the list is
// empty by accident: the markup checks below fail if the logo or tiles vanish.
const IMG_TAG = /<img\b[^>]*>/giu;
const ATTR_WIDTH = /\swidth="\d+"/u;
const ATTR_HEIGHT = /\sheight="\d+"/u;
const BRAND_MARK = 'class="brand-mark"';
const COMMENT = /\/\*[\s\S]*?\*\//gu;
const RUN_OF_SPACE = /\s+/gu;
// Innermost blocks only: a prelude, then declarations with no braces inside.
// An @media wrapper is therefore skipped and the rules inside it are still read.
const RULE = /([^{}]+)\{([^{}]*)\}/gu;

// Declarations ({ prop, value }) of every rule whose selector list names this
// exact selector, including copies inside @media blocks.
function declarationsFor(css, selector) {
  const found = [];
  for (const [, prelude, body] of css.replace(COMMENT, "").matchAll(RULE)) {
    const names = prelude
      .split(",")
      .map((part) => part.trim().replace(RUN_OF_SPACE, " "));
    if (!names.includes(selector)) continue;
    for (const declaration of body.split(";")) {
      const at = declaration.indexOf(":");
      if (at === -1) continue;
      found.push({
        prop: declaration.slice(0, at).trim().toLowerCase(),
        value: declaration.slice(at + 1).trim(),
      });
    }
  }
  return found;
}

// Whether a rule set reserves its own box: a real `width` (not min-width or
// max-width) and either a `height` or an aspect-ratio.
function reservesBox(declarations) {
  const has = (prop) => declarations.some((d) => d.prop === prop);
  return has("width") && (has("height") || has("aspect-ratio"));
}

test("every image declares its size, and inline logos and icons reserve their box in CSS", () => {
  const css = read("style.css");
  const missing = [];
  for (const page of PAGES)
    for (const tag of read(page).match(IMG_TAG) ?? [])
      if (!(ATTR_WIDTH.test(tag) && ATTR_HEIGHT.test(tag)))
        missing.push(`${page}: ${tag}`);
  assert.deepEqual(missing, [], "every <img> has width and height");

  for (const page of PAGES)
    assert.ok(read(page).includes(BRAND_MARK), `${page} has the logo`);

  for (const selector of [".brand-mark", ".glyph", ".icon"])
    assert.ok(
      reservesBox(declarationsFor(css, selector)),
      `${selector} reserves its width and height (or aspect-ratio) in CSS`
    );
});

test("the header and footer use the shared cask paths", () => {
  const css = read("style.css");
  for (const page of PAGES) {
    const header = read(page).match(SITE_HEADER)?.[0];
    assert.ok(header, `${page} header`);
    assert.ok(header.includes('viewBox="0 0 48 48"'), `${page} mark`);
    const marks = read(page).match(INLINE_MARK) ?? [];
    assert.equal(marks.length, 2, `${page} header and footer marks`);
    for (const mark of marks)
      assert.deepEqual(pathsOf(mark), pathsOf(read("brand/mark.svg")), page);
    // Decorative inside the home link: the word carries the name.
    assert.ok(header.includes('aria-hidden="true"'), `${page} mark is hidden`);
    assert.ok(
      header.includes('<span class="wordmark">Barrels</span'),
      `${page} wordmark`
    );
    assert.ok(
      header.includes('class="shared-header-grid"'),
      `${page} shared header app grid`
    );
    const apps = header.match(HEADER_APPS)[1].split("</li>").slice(0, -1);
    assert.ok(apps.length > 0, `${page} apps in the grid`);
    for (const app of apps)
      assert.match(app, HEADER_APP_PICTURE, `${page} each app has a picture`);
    assert.ok(
      header.includes(
        '<a class="shared-header-signin" data-account="https://account.barrels.gd" href="https://auth.barrels.gd/?returnTo=https://barrels.gd/">Sign in</a>'
      ),
      `${page} shared header Sign in`
    );
  }
  assert.match(css, WORDMARK_RULE);
});

test("the search field uses the brand tokens and drops native search styling", () => {
  const css = read("home.css");
  const field = declarationsFor(css, ".store-search input");
  const value = (prop) => field.find((d) => d.prop === prop)?.value;
  assert.equal(value("appearance"), "none");
  assert.equal(value("color-scheme"), "light dark");
  assert.equal(value("background-color"), "var(--barrels-ground)");
  assert.equal(value("color"), "var(--barrels-ink)");
});

test("keyboard focus stays visible on links, buttons and fields", () => {
  const css = read("style.css");
  const focusRules = [
    ...css.matchAll(/([^{}]*:focus-visible[^{}]*)\{([^}]*)\}/gu),
  ];
  assert.ok(focusRules.length >= 4, "focus rules exist");
  for (const [, selector, body] of focusRules)
    assert.ok(
      body.includes("var(--barrels-focus)") ||
        // On a coloured block the focus blue can vanish: its text colour.
        (selector.includes(".offer ") && body.includes("var(--text)")) ||
        (selector.includes(".sky .bubble") &&
          body.includes("var(--barrels-print)")),
      `${selector.trim()} draws the focus ring in the focus colour`
    );
  assert.ok(!css.includes("outline: none"), "no rule removes the outline");
  assert.ok(!css.includes("outline: 0"), "no rule removes the outline");
});

test("security headers: HSTS without subdomains or preload, frame and permissions limits", () => {
  const config = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  );
  const headers = Object.fromEntries(
    config.headers[0].headers.map((header) => [header.key, header.value])
  );
  assert.equal(
    headers["Strict-Transport-Security"],
    "max-age=31536000",
    "HSTS is one year with no includeSubDomains and no preload"
  );
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(
    headers["Permissions-Policy"],
    "camera=(), microphone=(), geolocation=(), payment=()"
  );
  // The static host copies the same lines (checked above), so the policy
  // cannot drift between the Vercel and Cloudflare Pages outputs.
  const lines = read("_headers").split("\n");
  assert.ok(lines.includes("  Strict-Transport-Security: max-age=31536000"));
});

// Layout: one centred column with side gutters, grids that step 1, 2, 3 (and
// 4 for the four-item lists) columns, and a hero that uses the desktop width.
test("layout is responsive: centred column, stepped grids and a full-width hero", () => {
  const css = read("style.css");
  assert.match(css, CSS_MAX_WIDTH, "centred container has a max width");
  assert.match(css, CSS_CENTRED, "container is centred");
  assert.match(css, MEDIA_TABLET, "tablet breakpoint");
  assert.match(css, MEDIA_DESKTOP, "desktop breakpoint");
  assert.match(css, MEDIA_WIDE, "wide breakpoint");
  assert.match(css, GRID_THREE, "three-column grid");
  assert.ok(!css.includes("* 14)"), "hero is not capped at the phone width");
  assert.ok(
    css.includes("env(safe-area-inset-left"),
    "gutters respect the left safe area"
  );
  for (const page of PAGES)
    assert.match(read(page), VIEWPORT_COVER, `${page} covers safe areas`);
});

// Notches and home indicators: with viewport-fit=cover the top and bottom
// padding must never drop below the device inset.
test("vertical padding respects the top and bottom safe-area insets", () => {
  const css = read("style.css");
  assert.match(
    css,
    PADDING_TOP_HEADING,
    "body top padding clears the status bar"
  );
  assert.match(
    css,
    PADDING_BOTTOM_HEADING,
    "body bottom padding clears the home indicator"
  );
  assert.match(
    css,
    PADDING_TOP_BODY,
    "phone top padding clears the status bar"
  );
  assert.match(
    css,
    PADDING_BOTTOM_PRIVACY,
    "privacy-open clearance adds the home indicator inset"
  );
});

// The fixed privacy bar clears a home bar and a landscape notch.
test("the fixed privacy bar offsets by the safe-area insets", () => {
  const card = declarations(cssRules(read("style.css")), ".privacy-card");
  for (const edge of ["bottom", "left", "right"])
    assert.ok(
      card[`padding-${edge}`]?.includes(`env(safe-area-inset-${edge}`),
      `privacy bar ${edge} padding`
    );
});

// Legal pages: plain-language terms and privacy, in the shared layout.
const LEGAL_PAGES = ["terms/index.html", "privacy/index.html"];
const LEGAL_UPDATED = {
  "terms/index.html": "Last updated 1 December 2026",
  "privacy/index.html": "Last updated 13 December 2026",
};
const FOOTER = /<footer class="site-footer">[\s\S]*?<\/footer>/u;
const LOCAL_LINK = /\s(?:href|src)="(\/[^"#?]*)(?:[#?][^"]*)?"/gu;

test("terms and privacy pages have a title, one h1, the shared footer and legal links", () => {
  for (const page of LEGAL_PAGES) {
    const html = read(page);
    assert.match(html, TITLE_TAG_PRESENT, `${page} title`);
    assert.equal((html.match(H1_TAG) ?? []).length, 1, `${page} one h1`);
    assert.match(html, LEGAL_H1, page);
    assert.ok(html.includes(LEGAL_UPDATED[page]), `${page} date`);
    assert.ok(
      html
        .replace(WHITESPACE_RUN, " ")
        .includes("If anything here is unclear, email support@barrels.gd."),
      `${page} plain-language note`
    );
    const footer = html.match(FOOTER)?.[0];
    assert.ok(footer, `${page} has the shared footer`);
    assert.ok(footer.includes('href="/terms/"'), `${page} footer links terms`);
    assert.ok(
      footer.includes('href="/privacy/"'),
      `${page} footer links privacy`
    );
  }
});

// Owner decision, 29 Dec 2026: help is one click away, not in every footer.
const SUPPORT_PAGES = [
  "contact/index.html",
  "privacy/index.html",
  "privacy/subprocessors/index.html",
  "terms/index.html",
];

test("no page credits a person, and only contact and legal pages show the support address", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(!mentionsHost(html, "eugine.me"), page);
    assert.ok(!html.includes("Built by"), page);
    assert.equal(
      html.includes("support@barrels.gd"),
      SUPPORT_PAGES.includes(page),
      page
    );
  }
});

test("every legal and footer link on the built site points at a page or file that exists", () => {
  for (const page of PAGES) {
    const html = read(page);
    for (const [, path] of html.matchAll(LOCAL_LINK)) {
      if (path === "/") {
        assert.ok(
          existsSync(new URL("./dist/index.html", import.meta.url)),
          page
        );
        continue;
      }
      const isFile = FILE_EXTENSION.test(path) && !path.endsWith("/");
      const candidates = isFile
        ? [path]
        : [`${path}index.html`, `${path.replace(TRAILING_SLASH, "")}.html`];
      const found = candidates.some((candidate) =>
        existsSync(new URL(`./dist${candidate}`, import.meta.url))
      );
      assert.ok(found, `${page} links ${path}, which is not built`);
    }
  }
});

// #2644: a submit before the Turnstile token arrives waits for it, then sends.
// Fake timers stand in for setTimeout so the 15 s wait runs instantly.
const fakeTimers = () => {
  const pending = new Map();
  let next = 0;
  return {
    setTimer: (fn) => {
      next += 1;
      pending.set(next, fn);
      return next;
    },
    clearTimer: (id) => pending.delete(id),
    fire: () => {
      for (const [id, fn] of pending) {
        pending.delete(id);
        fn();
      }
    },
    get count() {
      return pending.size;
    },
  };
};

test("token gate: a submit waits for the token, then sends with it", async () => {
  const timers = fakeTimers();
  const gate = createTokenGate(timers);
  const waiting = gate.wait();
  assert.equal(timers.count, 1);
  gate.provide("turnstile-test-token-01");
  assert.deepEqual(await waiting, { token: "turnstile-test-token-01" });
  assert.equal(timers.count, 0, "the timeout is cleared");
  assert.deepEqual(await gate.wait(), { token: "turnstile-test-token-01" });
});

test("token gate: no token within the wait times out", async () => {
  const timers = fakeTimers();
  const gate = createTokenGate(timers);
  const waiting = gate.wait();
  timers.fire();
  assert.deepEqual(await waiting, { error: "timeout" });
  gate.provide("turnstile-test-token-02");
  assert.equal(gate.token, "turnstile-test-token-02");
});

test("token gate: a widget error ends the wait with a clear message", async () => {
  const timers = fakeTimers();
  const gate = createTokenGate(timers);
  const waiting = gate.wait();
  gate.fail();
  assert.deepEqual(await waiting, { error: "widget" });
  assert.equal(timers.count, 0);
  assert.equal(gate.token, "");
  assert.equal(
    CHECK_FAILED_TEXT,
    "We could not check this browser. Please try again, or use the newsletter link."
  );
  const forms = read("forms.mjs");
  assert.ok(!forms.includes("Verification is still running"));
  assert.ok(forms.includes("turnstile.wait()"));
});

test("token gate: a failure before submit fails the next wait at once", async () => {
  const timers = fakeTimers();
  const gate = createTokenGate(timers);
  gate.fail();
  assert.equal(gate.failed, true);
  assert.deepEqual(await gate.wait(), { error: "widget" });
  assert.equal(timers.count, 0, "no 15 s wait");
});

test("token gate: a token or a reset after a failure clears it", async () => {
  const gate = createTokenGate(fakeTimers());
  gate.fail();
  gate.provide("turnstile-test-token-03");
  assert.equal(gate.failed, false);
  assert.deepEqual(await gate.wait(), { token: "turnstile-test-token-03" });
  gate.fail();
  gate.clear();
  assert.equal(gate.failed, false);
});

// Phone layout (#2636, #2695). The checks below read the stylesheet as rules
// and work out lengths from the token values, so a formatter rewrap or an
// equivalent calc() does not fail them.
const CSS_COMMENT = /\/\*.*?\*\//gsu;
const TOKEN_VAR = /var\((--[\w-]+)\)/gu;
const ENV_INSET = /env\([^()]*\)/gu;
const PX_UNIT = /(\d)px/gu;
const CALC_WORD = /calc/gu;
const ARITHMETIC = /^[\d\s.+\-*/()]*$/u;
const NUMBER_AT = /^\d+(\.\d+)?/u;
const EQUAL_TRACKS = /^(repeat\(2,.+\)|(\S+) \2)$/u;
const tidy = (text) => text.replace(WHITESPACE_RUN, " ").trim();

// Splits CSS into its rules: [{ selector, body }], where an at-rule's body is
// the text inside its braces.
function cssRules(css) {
  const text = css.replace(CSS_COMMENT, "");
  const rules = [];
  let start = 0;
  let depth = 0;
  let open = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "{") {
      if (depth === 0) open = index;
      depth++;
    } else if (text[index] === "}") {
      depth--;
      if (depth === 0) {
        rules.push({
          selector: tidy(text.slice(start, open)),
          body: text.slice(open + 1, index),
        });
        start = index + 1;
      }
    }
  }
  return rules;
}
// The parts of a selector list, each tidied: ".a,\n.b" gives [".a", ".b"].
const selectorParts = (text) => tidy(text).split(",").map(tidy);
// Every declaration of the rules that name this selector (or selector list),
// as one object. A rule grouped with other selectors still counts, and the
// order of the parts and the line breaks do not matter (#2694 review).
function declarations(rules, selector) {
  const found = {};
  const wanted = selectorParts(selector);
  for (const rule of rules) {
    const named = selectorParts(rule.selector);
    if (!wanted.every((part) => named.includes(part))) continue;
    for (const line of rule.body.split(";")) {
      const colon = line.indexOf(":");
      if (colon > 0)
        found[line.slice(0, colon).trim()] = tidy(line.slice(colon + 1));
    }
  }
  return found;
}
// Every rule in the sheet with the media query it sits in ("" at the top
// level), so a "phones only" check also sees the other media blocks.
const flatRules = (rules) =>
  rules.flatMap((rule) =>
    rule.selector.startsWith("@media ")
      ? cssRules(rule.body).map((inner) => ({
          ...inner,
          media: rule.selector.slice("@media ".length),
        }))
      : [{ ...rule, media: "" }]
  );
const mediaRules = (rules, query) =>
  cssRules(
    rules
      .filter((rule) => rule.selector === `@media ${query}`)
      .map((rule) => rule.body)
      .join("\n")
  );

// A length in px: tokens become their values and the device insets count as 0.
function pixels(value, tokens) {
  assert.ok(value, "the declaration exists");
  const source = value
    .replace(TOKEN_VAR, (_, name) => {
      const token = tokens.match(new RegExp(`${name}:\\s*([^;]+);`, "u"))?.[1];
      assert.ok(token, `${name} is defined`);
      return `(${token.trim()})`;
    })
    .replace(ENV_INSET, "0")
    .replace(PX_UNIT, "$1")
    .replace(CALC_WORD, "");
  assert.match(source, ARITHMETIC, `"${value}" is plain arithmetic`);
  let at = 0;
  const skip = () => {
    while (source[at] === " " || source[at] === "\n") at++;
  };
  const factor = () => {
    skip();
    if (source[at] === "(") {
      at++;
      const inner = sum();
      skip();
      at++;
      return inner;
    }
    const digits = source.slice(at).match(NUMBER_AT)?.[0];
    assert.ok(digits, `a number at ${at} in "${source}"`);
    at += digits.length;
    return Number(digits);
  };
  const product = () => {
    let result = factor();
    for (skip(); source[at] === "*" || source[at] === "/"; skip()) {
      const divide = source[at] === "/";
      at++;
      const next = factor();
      result = divide ? result / next : result * next;
    }
    return result;
  };
  function sum() {
    let result = product();
    for (skip(); source[at] === "+" || source[at] === "-"; skip()) {
      const minus = source[at] === "-";
      at++;
      const next = product();
      result = minus ? result - next : result + next;
    }
    return result;
  }
  return sum();
}

const PHONE = "not all and (min-width: 640px)";
const BACKDROP_WAIT = /--wait: ([\d.]+)s/gu;
const BACKDROP_MOTION =
  /pop-in ([\d.]+)s[\s\S]*?bob ([\d.]+)s[^;]*? (\d+) alternate/u;
const PHONE_HEADER = "not all and (min-width: 36rem)";
const CARD_OPEN = ".privacy-card:not([hidden])";
const TOUCH_TARGET_PX = 44;

// #2800: the prompt used to float in the middle of the first screen on a
// desktop. It is now a bar on the bottom edge at every width.
test("the privacy prompt is anchored to the bottom edge at every width", () => {
  const rules = flatRules(cssRules(read("style.css")));
  const card = rules.filter((rule) => rule.selector === ".privacy-card");
  assert.ok(card.length > 0);
  for (const rule of card) {
    assert.equal(rule.media, "", "no width-specific placement");
    assert.doesNotMatch(rule.body, FLOATING_PLACEMENT);
  }
  const bar = declarations(cssRules(read("style.css")), ".privacy-card");
  assert.equal(bar.position, "fixed");
  assert.equal(bar.bottom, "0");
  assert.equal(bar.left, "0");
  assert.equal(bar.right, "0");
  assert.ok(bar["max-height"]?.includes("50dvh"), "never taller than half");
});

test("the page keeps room under its content only while the prompt is open", () => {
  const rules = cssRules(read("style.css"));
  assert.ok(
    declarations(rules, `body:has(${CARD_OPEN})`)["padding-bottom"]?.includes(
      "env(safe-area-inset-bottom"
    ),
    "body keeps room with the bottom inset, at every width"
  );
  assert.ok(
    declarations(rules, `html:has(${CARD_OPEN})`)["scroll-padding-bottom"],
    "focus scrolls clear of the bar"
  );
  assert.equal(
    declarations(rules, ".privacy-card[hidden], .privacy-choices[hidden]")
      .display,
    "none",
    "a hidden prompt takes no room"
  );
});

test("the reserved room covers the stacked bar with its opt-out note", () => {
  const tokens = read("tokens.css");
  const rules = cssRules(read("style.css"));
  const px = (found, property) => pixels(found[property], tokens);
  const line = pixels("var(--line-height-body-base)", tokens);
  const bar = declarations(rules, ".privacy-card");
  const row = declarations(rules, ".privacy-actions button");
  // Padding top and bottom, three text lines, the opt-out note's three
  // lines, two gaps, one button row.
  const height =
    2 * pixels("var(--line-height-caption)", tokens) +
    6 * line +
    pixels("var(--line-height-caption)", tokens) +
    pixels("var(--line-height-caption)", tokens) +
    px(row, "min-height") +
    1;
  assert.ok(bar.gap, "the bar spaces its rows");
  const reserved = px(
    declarations(rules, `body:has(${CARD_OPEN})`),
    "padding-bottom"
  );
  assert.ok(
    reserved >= height,
    `reserved ${reserved}px covers a stacked bar ${height}px`
  );
  assert.equal(
    px(declarations(rules, `html:has(${CARD_OPEN})`), "scroll-padding-bottom"),
    reserved,
    "focus scrolling keeps the same room"
  );
});

test("prompt buttons are 44px targets, equal in weight, with a focus ring", () => {
  const tokens = read("tokens.css");
  const rules = cssRules(read("style.css"));
  for (const selector of [".privacy-actions button", ".privacy-choices"])
    assert.ok(
      pixels(declarations(rules, selector)["min-height"], tokens) >=
        TOUCH_TARGET_PX,
      `${selector} is a 44px target`
    );
  assert.match(
    declarations(rules, ".privacy-actions")["grid-template-columns"],
    EQUAL_TRACKS,
    "Accept and Decline share the row equally"
  );
  const focus = rules.find(
    (rule) =>
      rule.selector.includes(".privacy-actions button:focus-visible") &&
      rule.selector.includes(".privacy-choices:focus-visible")
  );
  assert.ok(focus?.body.includes("var(--barrels-focus)"), "focus ring colour");
});

// Owner decision, 30 Dec 2026: the header is the brand, the app grid and Sign
// in; the page links are in the footer, once.
test("the header has no page links and the footer has each one once", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(!html.match(SITE_HEADER)[0].includes("<nav"), page);
    const footer = html.match(FOOTER)[0];
    for (const href of ["/work-with-us/", "/services/", "/contact/"])
      assert.equal(footer.split(`href="${href}"`).length, 2, `${page} ${href}`);
  }
  assert.ok(!read("index.html").includes("home-links"), "no second link list");
});

test("the app list is as tall as its rows, with the same space above and below", () => {
  const list = declarations(
    cssRules(read("style.css")),
    ".shared-header-grid-list"
  );
  // Limited by the screen only: a fixed height cut the last row off.
  assert.equal(list["max-height"], "calc(100dvh - 6.5rem)");
  assert.equal(list.padding, "var(--barrels-space-4) var(--barrels-space-2)");
});

test("header and footer links are 44px targets", () => {
  const rules = cssRules(read("style.css"));
  const heights = [
    declarations(mediaRules(rules, PHONE_HEADER), ".site-header .brand"),
    declarations(rules, ".footer-links a, .footer-links .privacy-choices"),
    declarations(rules, ".footer-brand"),
  ];
  for (const found of heights) assert.equal(found["min-height"], "2.75rem");
});

test("the pictures behind the page name are decoration and stop within five seconds", () => {
  const html = read("index.html");
  assert.ok(html.includes('<div aria-hidden="true" class="backdrop">'));
  for (const name of ["title-backdrop", "search-backdrop"])
    assert.ok(html.includes(`<div aria-hidden="true" class="${name}">`), name);
  const css = read("home.css");
  assert.ok(!css.includes("infinite"), "nothing loops");
  // 100vw counts a classic scroll bar; without both the page scrolls sideways.
  for (const part of ["html:has(.home)", "body:has(> .home)"])
    assert.equal(declarations(cssRules(css), part)["overflow-x"], "clip");
  // Its own layer, over the bands: the search results open across them.
  assert.equal(declarations(cssRules(css), ".home-hero")["z-index"], "2");
  const waits = [...css.matchAll(BACKDROP_WAIT)].map(([, s]) => +s);
  const [, pop, bob, times] = css.match(BACKDROP_MOTION);
  assert.ok(Math.max(...waits) + Number(pop) + bob * times <= 5);
  const reduced = mediaRules(cssRules(css), "(prefers-reduced-motion: reduce)");
  assert.equal(declarations(reduced, ".home *").animation, "none !important");
});

test("phones drop the empty band under the header and the hero's doubled gaps", () => {
  const tokens = read("tokens.css");
  const rules = cssRules(read("style.css"));
  const phone = mediaRules(rules, PHONE);
  const desktopTop = pixels(
    declarations(rules, "main")["padding-block"],
    tokens
  );
  const phoneTop = pixels(declarations(phone, "main")["padding-top"], tokens);
  assert.ok(
    phoneTop <= pixels("var(--line-height-body-base)", tokens),
    `main starts ${phoneTop}px under the header on phones`
  );
  assert.ok(phoneTop < desktopTop, "desktop keeps its larger top padding");
  assert.ok(
    pixels(declarations(phone, ".hero").gap, tokens) <
      pixels(declarations(rules, ".hero, .section").gap, tokens),
    "the hero gap is tighter on phones"
  );
  assert.equal(
    pixels(
      declarations(phone, ".hero > .eyebrow, .hero > h1, .hero > .lead")[
        "margin-block"
      ],
      tokens
    ),
    0
  );
});

test("phones space sections one 32px step apart", () => {
  const tokens = read("tokens.css");
  const rules = cssRules(read("style.css"));
  const wide = pixels(declarations(rules, ".section")["margin-top"], tokens);
  const phone = pixels(
    declarations(mediaRules(rules, PHONE), ".section")["margin-top"],
    tokens
  );
  assert.ok(phone < wide, `${phone}px on phones, ${wide}px from 640px`);
  assert.ok(phone >= 24 && phone <= 36, `${phone}px is the 32px step`);
});

// Runs the built analytics module against a small stand-in page (#2703): the
// choice is the shared `barrels_consent` cookie, and Google Analytics starts
// only after Accept.
const FLOATING_PLACEMENT = /(?<![-\w])top:|translate|bottom: auto/u;
const SHARED_COOKIE = /^barrels_consent=1\.(accepted|declined)\.(\d+)$/u;

async function withStandInPage(initialCookie, run, options = {}) {
  const element = () => ({
    hidden: true,
    disabled: false,
    textContent: "",
    listeners: {},
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
    remove() {
      /* Nothing to detach in the stand-in page. */
    },
  });
  const ids = {
    "analytics-settings": element(),
    "analytics-open": element(),
    "analytics-description": element(),
    "analytics-accept": element(),
    "analytics-decline": element(),
  };
  const stored = new Map();
  const written = [];
  const loaded = [];
  const windowEvents = {};
  const page = {
    document: {
      get cookie() {
        return this.jar;
      },
      set cookie(value) {
        written.push(value);
      },
      jar: initialCookie,
      createElement: (tag) => ({ ...element(), tag }),
      head: {
        append(node) {
          loaded.push(node);
        },
      },
      getElementById: (id) => ids[id] ?? null,
      querySelector: () => null,
    },
    location: {
      origin: "https://barrels.gd",
      hostname: "barrels.gd",
      protocol: "https:",
    },
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
    },
    navigator: options.navigator ?? {},
    window: {
      addEventListener(type, handler) {
        windowEvents[type] = handler;
      },
      setInterval() {
        return 0;
      },
    },
  };
  // Swap the page globals in, and put back exactly what was there before.
  const originals = new Map();
  for (const [name, value] of Object.entries(page)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
  }
  try {
    // A fresh copy of the module per page: it reads the page once at load.
    await import(
      `${new URL("./dist/analytics.mjs", import.meta.url).href}?${Math.random()}`
    );
    await run({ ids, stored, written, loaded, page, windowEvents });
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

const sharedCookie = (choice, decidedAt = Date.now() - 1000) =>
  `barrels_consent=1.${choice}.${decidedAt}`;
const googleLoaded = (loaded) =>
  loaded.some((node) => String(node.src ?? "").includes("googletagmanager"));

test("a first visit asks, and nothing is collected before Accept", async () => {
  await withStandInPage("", ({ ids, loaded, written }) => {
    assert.equal(ids["analytics-settings"].hidden, false, "prompt is open");
    assert.equal(ids["analytics-open"].hidden, false, "footer link is there");
    assert.equal(googleLoaded(loaded), false, "no Google script yet");
    assert.deepEqual(
      written.filter((value) => value.startsWith("barrels_consent")),
      [],
      "nothing stored until a choice is made"
    );
  });
});

test("a shared Decline or Accept cookie from another Barrels site skips the prompt", async () => {
  await withStandInPage(sharedCookie("declined"), ({ ids, loaded }) => {
    assert.equal(ids["analytics-settings"].hidden, true);
    assert.equal(googleLoaded(loaded), false, "Decline keeps analytics off");
  });
  await withStandInPage(sharedCookie("accepted"), ({ ids, loaded }) => {
    assert.equal(ids["analytics-settings"].hidden, true);
    assert.equal(googleLoaded(loaded), true, "a shared Accept starts it");
  });
});

test("Decline writes the shared cookie with the shared attributes", async () => {
  await withStandInPage("", ({ ids, stored, written, loaded }) => {
    ids["analytics-decline"].listeners.click();
    const cookie = written.find((value) =>
      value.startsWith("barrels_consent=")
    );
    assert.ok(cookie, "the shared cookie is written");
    const [pair, ...attributes] = cookie.split("; ");
    assert.match(pair, SHARED_COOKIE);
    assert.equal(pair.split(".")[1], "declined");
    const maxAge = Number(
      attributes.find((a) => a.startsWith("Max-Age=")).slice(8)
    );
    // A Decline does not lapse, so its cookie asks for a browser's longest.
    const longest = 400 * 24 * 60 * 60;
    assert.ok(maxAge > longest - 5 && maxAge <= longest, "400 days");
    for (const attribute of [
      "Path=/",
      "SameSite=Lax",
      "Domain=.barrels.gd",
      "Secure",
    ])
      assert.ok(attributes.includes(attribute), attribute);
    assert.equal(
      JSON.parse(stored.get("barrels-analytics-consent-v1")).value,
      "declined",
      "the local fallback is kept too"
    );
    assert.equal(ids["analytics-settings"].hidden, true, "prompt closes");
    assert.equal(googleLoaded(loaded), false);
  });
});

test("Accept writes the shared cookie, starts analytics, and the footer link reopens the prompt", async () => {
  await withStandInPage("", ({ ids, written, loaded }) => {
    ids["analytics-accept"].listeners.click();
    const cookie = written.find((value) =>
      value.startsWith("barrels_consent=")
    );
    assert.match(cookie.split("; ")[0], SHARED_COOKIE);
    assert.equal(cookie.split("; ")[0].split(".")[1], "accepted");
    assert.equal(googleLoaded(loaded), true, "analytics starts after Accept");
    ids["analytics-open"].listeners.click();
    assert.equal(
      ids["analytics-settings"].hidden,
      false,
      "Privacy choices reopens"
    );
    ids["analytics-decline"].listeners.click();
    assert.ok(
      written.some((value) => value.startsWith("barrels_consent=1.declined.")),
      "withdrawing is one tap"
    );
  });
});

test("a search that finds nothing is counted only after Accept, with no words", async () => {
  const sent = (page) =>
    (page.window.dataLayer ?? [])
      .map((entry) => Array.from(entry))
      .filter((command) => command[1] === "search_found_nothing");
  await withStandInPage("", ({ page, windowEvents }) => {
    windowEvents["barrels:search-empty"]();
    assert.equal(sent(page).length, 0, "nothing before a choice");
  });
  await withStandInPage(sharedCookie("accepted"), ({ page, windowEvents }) => {
    windowEvents["barrels:search-empty"]();
    assert.equal(sent(page).length, 1);
    assert.deepEqual(Object.keys(sent(page)[0][2]).sort(), [
      "app",
      "environment",
      "page_location",
      "page_referrer",
      "page_title",
      "release",
      "schema_version",
      "send_to",
    ]);
  });
});

test("Do Not Track in any form beats a shared Accept cookie: no Google Analytics", async () => {
  for (const navigator of [
    { doNotTrack: "yes" },
    { doNotTrack: "1" },
    { msDoNotTrack: "1" },
    { globalPrivacyControl: true },
  ])
    await withStandInPage(
      sharedCookie("accepted"),
      ({ loaded }) => {
        assert.equal(googleLoaded(loaded), false, JSON.stringify(navigator));
      },
      { navigator }
    );
});

test("a browser opt-out signal blocks Accept and stores nothing", async () => {
  await withStandInPage(
    "",
    ({ ids, written, loaded }) => {
      assert.equal(ids["analytics-accept"].disabled, true);
      ids["analytics-accept"].listeners.click();
      assert.deepEqual(
        written.filter((value) => value.startsWith("barrels_consent")),
        []
      );
      assert.equal(googleLoaded(loaded), false);
    },
    { navigator: { globalPrivacyControl: true } }
  );
});

// #3998 (ADR-0075 decision 10): one public page says Barrels never sells
// personal data and lists the subprocessors, linked from the popup and footer.
const NEVER_SELLS_PAGE = "privacy/subprocessors/index.html";
const NEVER_SELLS_PATH = "/privacy/subprocessors/";
const SUBPROCESSOR_LIST = /<ul id="subprocessors">([\s\S]*?)<\/ul>/u;
const STRONG_NAME = /<strong>([^<]+)<\/strong>/gu;

test("the never-sells page states the promise and is linked from the popup, footer and policy", () => {
  const html = read(NEVER_SELLS_PAGE);
  const text = html.replace(WHITESPACE_RUN, " ");
  assert.equal((html.match(H1_TAG) ?? []).length, 1);
  assert.ok(text.includes("Barrels never sells personal data"));
  for (const page of ["index.html", "privacy/index.html", NEVER_SELLS_PAGE]) {
    const built = read(page);
    assert.ok(
      built.match(FOOTER)?.[0].includes(`href="${NEVER_SELLS_PATH}"`),
      `${page} footer links the page`
    );
    assert.match(
      built,
      new RegExp(
        `<section[^>]*id="analytics-settings"[\\s\\S]*?href="${NEVER_SELLS_PATH}"`,
        "u"
      ),
      `${page} popup links the page`
    );
  }
  assert.ok(read("privacy/index.html").includes(`href="${NEVER_SELLS_PATH}"`));
});

test("the subprocessor list covers every third party the site loads", () => {
  const listed = [
    ...(read(NEVER_SELLS_PAGE).match(SUBPROCESSOR_LIST)?.[1] ?? "").matchAll(
      STRONG_NAME
    ),
  ].map(([, name]) => name);
  assert.ok(listed.length > 0, "list is present");
  const csp = JSON.parse(
    readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
  ).headers[0].headers.find(
    ({ key }) => key === "Content-Security-Policy"
  ).value;
  const GOOGLE_HOSTS = [
    "google-analytics.com",
    "googletagmanager.com",
    "www.google.com",
  ];
  const CLOUDFLARE_HOSTS = ["cloudflare.com", "cloudflareinsights.com"];
  const operatorFor = (host) => {
    if (GOOGLE_HOSTS.some((suffix) => host.endsWith(suffix))) return "Google";
    if (CLOUDFLARE_HOSTS.some((suffix) => host.endsWith(suffix)))
      return "Cloudflare";
    return null;
  };
  for (const host of hostsIn(csp)) {
    const operator = operatorFor(host);
    if (operator)
      assert.ok(listed.includes(operator), `${host} needs ${operator} listed`);
  }
  // Used elsewhere in Barrels and named in the privacy policy.
  for (const name of [
    "PostHog",
    "Sentry",
    "Stripe",
    "WiPay",
    "Resend",
    "DigitalOcean",
  ])
    assert.ok(listed.includes(name), `${name} listed`);
});

test("the Weather tile shows the GMS forecast, attributed and linked", () => {
  const html = read("index.html");
  const [weather] = tilesIn(html);
  assert.equal(weather.name, "Weather", "weather leads the page");
  assert.equal(weather.href, "https://weather.barrels.gd");
  assert.ok(
    weather.tile.includes("Forecast by the Grenada Meteorological Service"),
    "attribution is in the static HTML, so it shows with scripts off"
  );
  // Each place forecast.mjs fills is in the page.
  for (const [name] of read("forecast.mjs").matchAll(/data-forecast[\w-]*/gu))
    assert.ok(html.includes(name), `${name} is on the page`);
  assert.ok(html.includes("data-forecast-alerts-card\n        hidden"));
  assert.ok(weather.tile.includes("See the Alert hub for current warnings."));
  assert.ok(
    !weather.tile.includes('data-forecast-alerts-status role="status"')
  );
  assert.ok(!html.includes("No active warnings from GMS."));
  assert.ok(html.includes('src="/forecast.mjs"'));
  assert.ok(existsSync(new URL("./dist/forecast.mjs", import.meta.url)));
  assert.ok(existsSync(new URL("./dist/forecast-logic.mjs", import.meta.url)));
});

// Runs the built forecast.mjs against a stand-in tile and card, with one answer
// for each of the two feeds (null: that feed fails, "slow": no answer yet).
// `back` holds the answers after the visitor comes back with the Back button,
// and `late` what the slow first read answers after that.
let forecastRuns = 0;
const forecastPage = async ({
  back,
  late,
  random = 0,
  retry,
  steps,
  ...first
}) => {
  let answers = first;
  const waiting = new Map();
  const feedReads = [];
  const warningReadTimes = [];
  const listeners = {};
  const timers = new Map();
  let visible = true;
  let reads = 0;
  let activeElement;
  let forecastReads = 0;
  let elapsed = 0;
  let wall = 0;
  const wallClock = class extends Date {
    static now() {
      return wall;
    }
  };
  const part = () => ({
    hidden: true,
    dataset: {},
    children: [],
    get textContent() {
      return (
        this.text ??
        this.children
          .map((child) =>
            typeof child === "string" ? child : child.textContent
          )
          .join(" ")
      );
    },
    set textContent(text) {
      this.text = text;
      this.writes += 1;
    },
    writes: 0,
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.text = undefined;
      this.writes += 1;
      this.children = children;
    },
    setAttribute(name, value) {
      this[name] = value;
    },
    removeAttribute(name) {
      delete this[name];
    },
  });
  const tileParts = {
    "[data-forecast-high]": part(),
    "[data-forecast-line]": part(),
    "[data-forecast-alerts-status]": part(),
  };
  const cardParts = {
    "[data-forecast-alerts]": part(),
    "[data-forecast-alerts-title]": part(),
    "[data-forecast-alerts-note]": part(),
  };
  const list = cardParts["[data-forecast-alerts]"];
  const replaceList = list.replaceChildren;
  const staleHidesGuidance = declarationsFor(
    read("home.css"),
    ".gms-alerts[data-warning-stale] .warning-guidance"
  ).some(({ prop, value }) => prop === "display" && value === "none");
  const card = {
    hidden: true,
    contains: (element) => Object.values(cardParts).includes(element),
    toggleAttribute(name, enabled) {
      this[name] = enabled;
    },
    querySelector: (name) => cardParts[name],
  };
  const tile = {
    dataset: { forecast: "" },
    focus() {
      activeElement = tile;
      listeners.blur?.();
    },
    querySelector: (name) => tileParts[name],
  };
  const page = {
    get "[data-forecast]"() {
      return "forecast" in tile.dataset ? tile : null;
    },
    "[data-forecast-retry]": {
      ...part(),
      addEventListener: (name, callback) => {
        listeners[name] = callback;
      },
    },
    "[data-forecast-alerts-card]": card,
    "[data-forecast-alerts-announcement]": part(),
    "[data-forecast-announcement]": part(),
  };
  const stand = {
    document: {
      querySelector: (name) => page[name],
      get activeElement() {
        return activeElement;
      },
      get visibilityState() {
        return visible ? "visible" : "hidden";
      },
      addEventListener: (name, listener) => {
        listeners[name] = listener;
      },
      createElement: part,
      createElementNS: part,
    },
    location: { hostname: "barrels.gd" },
    Date: wallClock,
    Math: Object.create(Math, { random: { value: () => random } }),
    performance: { now: () => elapsed },
    setTimeout: (callback, delay) => {
      timers.set(callback, delay);
      return callback;
    },
    clearTimeout: (callback) => timers.delete(callback),
    addEventListener: (name, listener) => {
      listeners[name] = listener;
    },
    fetch: (url, options) => {
      if (options?.method === "HEAD") {
        return Promise.resolve({
          ok: true,
          headers: { get: () => answers.clock ?? null },
        });
      }
      const feed = String(url).includes("latest-active")
        ? "alerts"
        : "forecast";
      feedReads.push(feed);
      if (feed === "alerts") {
        reads += 1;
        warningReadTimes.push(elapsed);
      } else forecastReads += 1;
      const answer = (body) =>
        body
          ? Promise.resolve({
              ok: true,
              json: () =>
                Promise.resolve(
                  feed === "alerts" &&
                    body.data &&
                    !Object.hasOwn(body, "count")
                    ? { count: body.data.length, ...body }
                    : body
                ),
            })
          : Promise.reject(new TypeError("no connection"));
      if (answers[feed] !== "slow") return answer(answers[feed]);
      return new Promise((resolve) => {
        assert.ok(!waiting.has(feed), `Overlapping ${feed} requests`);
        waiting.set(feed, () => resolve(answer(late[feed])));
      });
    },
  };
  const before = Object.keys(stand).map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]);
  for (const [name, value] of Object.entries(stand))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  const snapshots = [];
  try {
    forecastRuns += 1;
    await import(`./dist/forecast.mjs?run=${forecastRuns}`);
    // Allow immediate mock answers to settle without advancing the fake timer.
    const settled = () =>
      new Promise((resolve) => {
        setImmediate(resolve);
      });
    const visibility = (next) => {
      visible = next;
      listeners.visibilitychange?.();
    };
    await settled();
    listeners.pageshow?.({ persisted: false });
    if (retry) {
      answers = retry;
      listeners.click?.();
      await settled();
    }
    if (back) {
      answers = back;
      listeners.pagehide?.({ persisted: true });
      listeners.pageshow?.({ persisted: true });
      await settled();
    }
    for (const step of steps ?? []) {
      elapsed += step.elapsed ?? (step.event === "tick" ? 300_000 : 0);
      wall +=
        step.wall ?? step.elapsed ?? (step.event === "tick" ? 300_000 : 0);
      if (step.answers) answers = step.answers;
      if (step.event === "hidden") visibility(false);
      if (step.event === "visible") visibility(true);
      if (step.event === "pagehide") listeners.pagehide?.({ persisted: true });
      if (step.event === "pageshow") listeners.pageshow?.({ persisted: true });
      if (step.event === "focusRetry")
        activeElement = page["[data-forecast-retry]"];
      if (step.event === "blur") tile.focus();
      if (step.event === "click") listeners.click();
      if (step.event === "focus") listeners.focus?.();
      if (step.failDraw) {
        list.replaceChildren = function () {
          this.replaceChildren = replaceList;
          throw new Error("Invented list drawing failure");
        };
      }
      if (step.event === "release")
        for (const [feed, arrive] of waiting) {
          if (step.feed && step.feed !== feed) continue;
          waiting.delete(feed);
          arrive();
        }
      if (step.event === "tick") {
        for (const tick of [...timers.keys()]) {
          timers.delete(tick);
          tick();
        }
      }
      await settled();
      snapshots.push(snapshot());
    }
    if (late) {
      for (const arrive of waiting.values()) arrive();
      waiting.clear();
      await settled();
    }
  } finally {
    for (const [name, descriptor] of before)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
  }
  return { ...snapshot(), snapshots };

  function snapshot() {
    return {
      card,
      headlines: cardParts["[data-forecast-alerts]"].children.map(
        (item) =>
          item.children[0]?.children[1]?.textContent ??
          item.children[1]?.textContent ??
          item.textContent
      ),
      title: cardParts["[data-forecast-alerts-title]"].textContent,
      note: cardParts["[data-forecast-alerts-note]"].textContent,
      announcement: page["[data-forecast-alerts-announcement]"].textContent,
      forecastAnnouncement: page["[data-forecast-announcement]"].textContent,
      forecastAnnouncementWrites: page["[data-forecast-announcement]"].writes,
      reads,
      warningReadTimes: [...warningReadTimes],
      feedReads: [...feedReads],
      retryHidden: page["[data-forecast-retry]"].hidden,
      retryBusy: page["[data-forecast-retry]"]["aria-disabled"] === "true",
      retryFocused: activeElement === page["[data-forecast-retry]"],
      tileFocused: activeElement === tile,
      forecastReads,
      titleLanguages: list.children.flatMap((item) =>
        item.children
          .filter((node) => node.className === "warning-part")
          .map((node) => node.children[1].lang)
      ),
      interval: [...timers.values()],
      announcementWrites: page["[data-forecast-alerts-announcement]"].writes,
      renderedList: cardParts["[data-forecast-alerts]"].children
        .map(visibleText)
        .join(" "),
      listText: list.textContent,
      listWrites: cardParts["[data-forecast-alerts]"].writes,
      line: tileParts["[data-forecast-line]"].textContent,
      status: tileParts["[data-forecast-alerts-status]"].textContent,
      unavailable: tile.dataset.forecast === "unavailable",
    };
  }

  function visibleText(node) {
    if (typeof node === "string") return node;
    if (
      staleHidesGuidance &&
      card["data-warning-stale"] &&
      node.className === "warning-guidance"
    )
      return "";
    return node.text ?? node.children.map(visibleText).join(" ");
  }
};
const FORECAST_BODY = {
  as_of: "2026-12-27T10:00:00Z",
  base_date: "2026-12-27",
  periods: [
    {
      date: "2026-12-27",
      high: 31,
      low: 24,
      conditions: [
        { icon: "sun", value: "Mostly sunny", label: "Weather type" },
      ],
    },
  ],
};
const NOT_CHECKED = /could not check for warnings/iu;
const NEWEST_FAILED = /newest check failed/iu;
const NO_WARNINGS = /No active warnings/u;
const NO_FORECAST = /forecast is not available right now/u;

test("warnings that could not be read are never shown as calm weather", async () => {
  const failed = await forecastPage({ forecast: FORECAST_BODY, alerts: null });
  assert.equal(failed.line, "High for Sunday. Mostly sunny");
  assert.match(failed.title, NOT_CHECKED);
  assert.ok(!failed.card.hidden);
  assert.equal(failed.status, "Weather warnings could not be checked.");
  // An answer that is not a list of warnings is a failed read too.
  const odd = await forecastPage({ forecast: FORECAST_BODY, alerts: {} });
  assert.match(odd.title, NOT_CHECKED);
  const nothing = await forecastPage({ forecast: null, alerts: null });
  assert.match(nothing.title, NOT_CHECKED);
  assert.ok(nothing.unavailable, "no sunny picture without a forecast");
  assert.ok(!failed.unavailable, "the forecast itself was read");

  const calm = await forecastPage({
    forecast: FORECAST_BODY,
    alerts: { data: [] },
  });
  assert.match(calm.status, NO_WARNINGS);
  assert.ok(calm.card.hidden, "no card without a warning");
  assert.equal(calm.announcement, calm.status);
  const warned = await forecastPage({
    forecast: FORECAST_BODY,
    alerts: {
      data: [
        {
          status: "Actual",
          msg_type: "Alert",
          info: [{ headline: "Small craft warning", severity: "Moderate" }],
        },
      ],
    },
  });
  assert.equal(warned.status, "See the warnings above.");
  assert.ok(!warned.card.hidden, "the card shows");
  assert.deepEqual(warned.headlines, ["Small craft warning"]);
});

test("a warning waits for no forecast, and is read again after Back", async () => {
  const warning = (headline) => ({
    data: [{ status: "Actual", msg_type: "Alert", info: [{ headline }] }],
  });
  const slow = await forecastPage({
    forecast: "slow",
    alerts: warning("Small craft warning"),
  });
  assert.deepEqual(slow.headlines, ["Small craft warning"]);
  assert.ok(!slow.card.hidden);

  const quiet = { forecast: FORECAST_BODY, alerts: { data: [] } };
  const storm = { forecast: null, alerts: warning("Storm warning") };
  const worse = await forecastPage({ ...quiet, back: storm });
  assert.deepEqual(worse.headlines, ["Storm warning"]);
  assert.ok(!worse.card.hidden);
  assert.equal(worse.status, "See the alerts above.");
  assert.ok(!worse.unavailable);
  assert.equal(worse.line, "High for Sunday. Mostly sunny");
  assert.equal(worse.forecastReads, 1);
  const over = await forecastPage({ ...storm, back: quiet });
  assert.deepEqual(over.headlines, []);
  assert.ok(over.card.hidden, "an ended warning goes away");
  assert.match(over.status, NO_WARNINGS);
  assert.ok(!over.unavailable);
  const lost = await forecastPage({
    ...storm,
    back: { forecast: null, alerts: null },
  });
  assert.match(lost.note, NEWEST_FAILED);
  assert.deepEqual(lost.headlines, ["Storm warning"]);
  assert.ok(!lost.card.hidden);
  assert.equal(lost.listWrites, 1);

  const unchanged = await forecastPage({ ...storm, back: storm });
  assert.equal(unchanged.listWrites, 1);
});

test("an older answer that arrives last never replaces a newer one", async () => {
  const storm = {
    data: [
      {
        status: "Actual",
        msg_type: "Alert",
        info: [{ headline: "Storm warning" }],
      },
    ],
  };
  // The first read fails late, or answers late with an old empty list.
  for (const alerts of [null, { data: [] }]) {
    const page = await forecastPage({
      forecast: "slow",
      alerts: "slow",
      back: { forecast: FORECAST_BODY, alerts: storm },
      late: { forecast: null, alerts },
    });
    assert.deepEqual(page.headlines, ["Storm warning"]);
    assert.ok(!page.card.hidden, "the warning stays");
    assert.equal(page.status, "See the alerts above.");
    assert.equal(page.line, "High for Sunday. Mostly sunny");
    assert.ok(!page.unavailable);
  }
  // Positive control: with no newer read, the late answer does show.
  const alone = await forecastPage({
    forecast: "slow",
    alerts: "slow",
    late: { forecast: FORECAST_BODY, alerts: storm },
  });
  assert.deepEqual(alone.headlines, ["Storm warning"]);
});

const PAGE_CLOCK = "Fri, 01 Jan 2027 13:15:00 GMT";
const warningAnswer = (...data) => ({
  forecast: FORECAST_BODY,
  alerts: { data, count: data.length },
  clock: PAGE_CLOCK,
});
const liveAlert = (identifier, severity) => ({
  identifier,
  status: "Actual",
  msg_type: "Alert",
  info: [{ severity, headline: identifier, effective: "2027-01-01T10:00:00Z" }],
});

test("a warning title gets a language only for a readable non-English tag", async () => {
  const alerts = [
    ["Alerte de houle", "fr-GP"],
    ["Heavy surf", "EN-gd"],
    ["Gusts", "fr--GP"],
    ["Lightning", 'fr" onclick="alert(1)'],
    ["Swells", undefined],
  ].map(([headline, language]) => {
    const alert = liveAlert(headline, "Moderate");
    alert.info[0].language = language;
    return alert;
  });
  const page = await forecastPage(warningAnswer(...alerts));
  assert.deepEqual(page.titleLanguages, [
    "fr-GP",
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});

test("visible ticks and returns read once, moving from quiet to new, raised, updated and ended", async () => {
  const initial = warningAnswer();
  const first = warningAnswer(liveAlert("Surf", "Moderate"));
  const raised = warningAnswer(liveAlert("Surf", "Severe"));
  const update = warningAnswer({
    ...liveAlert("Surge", "Extreme"),
    msg_type: "Update",
  });
  const {
    snapshots: [one, same, hidden, idle, away, back, shown, updated, ended],
  } = await forecastPage({
    ...initial,
    steps: [
      { event: "tick", answers: first },
      { event: "tick" },
      { event: "hidden" },
      { event: "tick", answers: raised },
      { event: "pagehide" },
      { event: "visible" },
      { event: "pageshow" },
      { event: "tick", answers: update },
      { event: "tick", answers: initial },
    ],
  });
  assert.deepEqual(one.interval, [30_000]);
  assert.equal(one.announcement, same.announcement);
  assert.equal(one.listWrites, same.listWrites);
  assert.equal(one.announcementWrites, same.announcementWrites);
  assert.deepEqual(hidden.interval, []);
  assert.equal(idle.reads, same.reads);
  assert.equal(away.reads, idle.reads);
  assert.equal(back.reads, idle.reads + 1);
  assert.equal(shown.reads, back.reads);
  assert.equal(back.announcementWrites, one.announcementWrites + 1);
  assert.ok(one.announcement.includes("Yellow · Be aware"));
  assert.ok(back.announcement.includes("Orange · Be prepared"));
  assert.ok(updated.announcement.includes("Red · Take action now"));
  assert.deepEqual(updated.headlines, ["Surge"]);
  assert.equal(ended.status, "No active warnings from GMS.");
});

test("a successful site clock separates current and coming parts and reads their start aloud", async () => {
  const current = liveAlert("Yellow water", "Moderate");
  current.info.push({
    severity: "Extreme",
    headline: "Red water",
    effective: "2027-01-01T16:00:00Z",
  });
  const page = await forecastPage(warningAnswer(current));
  assert.deepEqual(page.headlines, ["Yellow water"]);
  assert.ok(page.renderedList.includes("Red water"));
  assert.ok(
    page.announcement.includes("Starts 1 Jan 2027, 12:00 Grenada time")
  );
  const withoutClock = await forecastPage({
    ...warningAnswer(current),
    clock: null,
  });
  assert.deepEqual(withoutClock.headlines, ["Red water"]);
  assert.ok(!withoutClock.title.includes("in force"));
});

test("each warning shows and speaks its own areas, or says that none are named", async () => {
  const one = liveAlert("Surge", "Extreme");
  one.info[0].areas = [{ area_desc: "Saint George" }];
  const several = liveAlert("Surf", "Severe");
  several.info[0].areas = [
    { area_desc: "Carriacou" },
    { area_desc: "Petite Martinique" },
  ];
  const none = liveAlert("Haze", "Moderate");
  none.info[0].areas = [];
  const page = await forecastPage(warningAnswer(one, several, none));
  assert.deepEqual(page.headlines, ["Surge", "Surf", "Haze"]);
  for (const output of [page.renderedList, page.announcement]) {
    const order = [
      "Surge",
      "Areas: Saint George",
      "Surf",
      "Areas: Carriacou, Petite Martinique",
      "Haze",
      "Areas: none named",
    ].map((words) => output.indexOf(words));
    assert.ok(!order.includes(-1), output);
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b)
    );
  }
});

test("an All Clear for one area keeps warnings in the heading while one is in force", async () => {
  const ended = liveAlert("Advisory ends for the south", "Severe");
  ended.info[0].response_types = ["AllClear"];
  ended.info[0].areas = [{ area_desc: "South" }];
  const both = await forecastPage(
    warningAnswer(ended, liveAlert("Surge", "Extreme"))
  );
  assert.equal(both.title, "Weather warnings and updates");
  assert.deepEqual(both.headlines, ["Surge", "Advisory ends for the south"]);
  assert.ok(both.renderedList.includes("Areas: South"));
  assert.ok(!both.renderedList.includes("The danger has passed"));
  assert.ok(!both.announcement.includes("The danger has passed"));
  const only = await forecastPage(warningAnswer(ended));
  assert.equal(only.title, "Weather alerts and updates");
});

test("a listed alert contradicting the site clock keeps neutral times and cannot confirm calm", async () => {
  const ended = liveAlert("Still listed", "Severe");
  ended.info[0].expires = "2027-01-01T13:13:59Z";
  const ahead = liveAlert("Sent ahead", "Extreme");
  ahead.sent = "2027-01-01T13:16:01Z";
  for (const alert of [ended, ahead]) {
    const page = await forecastPage(warningAnswer(alert));
    assert.deepEqual(page.headlines, [alert.identifier]);
    assert.equal(page.status, "See the warnings above.");
    assert.equal(page.title, "Weather warnings");
    assert.ok(page.renderedList.includes("Start 1 Jan"));
    assert.ok(!page.announcement.includes("Started"));
    assert.doesNotMatch(page.announcement, NO_WARNINGS);
  }
});

test("a failed list draw is retried with the same answer", async () => {
  const warning = warningAnswer(liveAlert("Surf", "Moderate"));
  const {
    snapshots: [failed, redrawn],
  } = await forecastPage({
    ...warningAnswer(),
    steps: [
      { event: "tick", answers: warning, failDraw: true },
      { event: "tick", elapsed: 30_000 },
    ],
  });
  assert.match(failed.title, NOT_CHECKED);
  assert.equal(failed.listWrites, 0);
  assert.deepEqual(redrawn.headlines, ["Surf"]);
  assert.equal(redrawn.listWrites, 1);
});

test("a first failed check retries after 30 seconds, then waits five minutes", async () => {
  const first = warningAnswer(liveAlert("Surf", "Moderate"));
  const { snapshots } = await forecastPage({
    ...first,
    steps: [
      { event: "tick", answers: { ...first, alerts: null } },
      { event: "tick", elapsed: 29_999 },
      { event: "tick", elapsed: 1 },
      ...Array.from({ length: 9 }, () => ({ event: "tick", elapsed: 30_000 })),
      { event: "tick", elapsed: 29_999 },
      { event: "tick", elapsed: 1, answers: first },
      { event: "tick", answers: { ...first, alerts: null } },
      { event: "tick", elapsed: 30_000, answers: first },
    ],
  });
  assert.deepEqual(
    snapshots.map(({ reads }) => reads),
    [2, 2, 3, ...new Array(10).fill(3), 4, 5, 6]
  );
});

test("the quick retry spreads the first follow-up within 30 to 35 seconds", async () => {
  const first = warningAnswer();
  const { snapshots } = await forecastPage({
    ...first,
    alerts: null,
    random: 0.9998,
    steps: [
      { event: "tick", elapsed: 30_000 },
      { event: "tick", elapsed: 4998 },
      { event: "tick", elapsed: 1 },
      { event: "tick", elapsed: 35_000 },
    ],
  });
  assert.deepEqual(
    snapshots.map(({ reads }) => reads),
    [1, 1, 2, 2]
  );
  assert.deepEqual(snapshots[0].interval, [4999]);
});

test("the stale mark hides All Clear guidance while waiting and after failure", async () => {
  const clear = liveAlert("All Clear for South", "Severe");
  Object.assign(clear.info[0], {
    response_types: ["AllClear"],
    areas: [{ area_desc: "South" }],
    expires: "2027-01-01T18:00:00Z",
  });
  const first = warningAnswer(clear);
  const {
    snapshots: [fresh, pending, failed, recovered],
  } = await forecastPage({
    ...first,
    late: { alerts: null },
    steps: [
      {},
      { event: "tick", answers: { ...first, alerts: "slow" } },
      { event: "release" },
      { event: "tick", elapsed: 30_000, answers: first },
    ],
  });
  assert.ok(fresh.renderedList.includes("The danger has passed"));
  assert.ok(fresh.announcement.includes("The danger has passed"));
  assert.ok(fresh.announcement.includes("Areas: South"));
  assert.equal(fresh.announcement.split("Areas: South").length, 2);
  assert.ok(!fresh.announcement.includes("these areas: South"));
  for (const page of [fresh, pending, failed, recovered])
    assert.ok(page.renderedList.includes("Areas: South"));
  assert.ok(failed.announcement.includes("Areas: South"));
  for (const page of [pending, failed]) {
    assert.ok(page.renderedList.includes("All Clear for South"));
    assert.ok(!page.renderedList.includes("The danger has passed"));
    assert.ok(!page.announcement.includes("The danger has passed"));
  }
  assert.ok(recovered.renderedList.includes("The danger has passed"));
});

test("a partial answer keeps an earlier All Clear without its guidance", async () => {
  const clear = liveAlert("All Clear for South", "Severe");
  Object.assign(clear.info[0], {
    response_types: ["AllClear"],
    areas: [{ area_desc: "South" }],
    expires: "2027-01-01T18:00:00Z",
  });
  const first = warningAnswer(clear);
  const partial = warningAnswer(liveAlert("Surf", "Moderate"));
  partial.alerts.count += 1;
  const {
    snapshots: [fresh, incomplete],
  } = await forecastPage({
    ...first,
    steps: [{}, { event: "tick", answers: partial }],
  });
  assert.ok(fresh.listText.includes("The danger has passed"));
  assert.deepEqual(incomplete.headlines, ["Surf", "All Clear for South"]);
  assert.ok(incomplete.listText.includes("Areas: South"));
  assert.ok(incomplete.announcement.includes("Areas: South"));
  assert.ok(!incomplete.listText.includes("The danger has passed"));
  assert.ok(!incomplete.announcement.includes("The danger has passed"));
});

test("partial and failed rereads keep prior alerts and the last good check time", async () => {
  const first = warningAnswer(liveAlert("Surf", "Moderate"));
  const partial = warningAnswer(liveAlert("Surge", "Extreme"));
  partial.alerts.count = 2;
  const failure = { ...first, alerts: null };
  const {
    snapshots: [incomplete, failed, stillFailed, calm, lostCalm],
  } = await forecastPage({
    ...first,
    steps: [
      { event: "tick", answers: partial },
      { event: "tick", answers: failure },
      { event: "tick" },
      { event: "tick", answers: warningAnswer() },
      { event: "tick", answers: failure },
    ],
  });
  assert.deepEqual(incomplete.headlines, ["Surge", "Surf"]);
  assert.ok(incomplete.note.includes("incomplete"));
  assert.ok(
    failed.note.includes("Last checked 1 Jan 2027, 09:15 Grenada time")
  );
  assert.ok(!failed.title.includes("in force"));
  assert.deepEqual(stillFailed.headlines, failed.headlines);
  assert.equal(stillFailed.note, failed.note);
  assert.equal(stillFailed.announcementWrites, failed.announcementWrites);
  assert.match(calm.status, NO_WARNINGS);
  assert.match(lostCalm.title, NOT_CHECKED);
  assert.equal(lostCalm.status, "Weather warnings could not be checked.");
});

test("collapsed homepage rows wrap app names and preserve generous native summaries", () => {
  const css = read("home.css");
  const summary = declarationsFor(css, ".band > summary");
  const names = declarationsFor(css, ".band h2 small");
  assert.ok(
    summary.some(
      ({ prop, value }) => prop === "min-height" && value === "5.5rem"
    )
  );
  assert.ok(
    declarationsFor(css, ".band h2").some(
      ({ prop, value }) => prop === "overflow-wrap" && value === "anywhere"
    )
  );
  assert.ok(
    !names.some(
      ({ prop }) => prop === "white-space" || prop === "text-overflow"
    )
  );
});

test("empty search uses literal terms, a reset control, and a single live message", () => {
  const html = read("index.html");
  const store = read("store.mjs");
  assert.ok(!html.includes('aria-describedby="store-search-status"'));
  assert.ok(store.includes(`No apps match "\${query}".`));
  assert.ok(store.includes("See all apps"));
  assert.ok(store.includes('input.value = ""'));
  assert.ok(store.includes("input.focus()"));
});

test("weather retry sits outside the official source link and reads both failed feeds once", async () => {
  const html = read("index.html");
  const [weather] = tilesIn(html);
  assert.ok(!weather.tile.split("</a>")[0].includes("data-forecast-retry"));
  assert.ok(html.includes("data-forecast-retry"));
  const page = await forecastPage({
    forecast: null,
    alerts: null,
    retry: {
      forecast: FORECAST_BODY,
      alerts: {
        data: [
          {
            status: "Actual",
            msg_type: "Alert",
            info: [{ headline: "Storm after retry" }],
          },
        ],
      },
    },
  });
  assert.deepEqual(page.feedReads, [
    "forecast",
    "alerts",
    "forecast",
    "alerts",
  ]);
  assert.deepEqual(page.headlines, ["Storm after retry"]);
  assert.ok(!page.unavailable);
  assert.ok(page.retryHidden);
});

test("sign-up email fields describe their inline error and delivery result", () => {
  const html = read("index.html");
  assert.ok(
    html.includes('aria-describedby="newsletter-email-error newsletter-status"')
  );
  for (const id of SOON_APPS.map(({ id }) => id)) {
    assert.ok(html.includes(`notify-${id}-email-error notify-${id}-status`));
  }
  assert.ok(read("forms.mjs").includes("Your sign-up was not sent."));
});

test("a lost sign-up response is unconfirmed and a refusal keeps its wording", async (t) => {
  const noop = () => undefined;
  const submitButton = { before: noop, disabled: false };
  const result = {};
  const email = {
    id: "newsletter-email",
    minLength: -1,
    maxLength: -1,
    value: "weather@example.com",
    addEventListener: noop,
    setAttribute: noop,
  };
  let submit;
  const form = {
    elements: { namedItem: () => email },
    reset: () => assert.fail("A failed sign-up must keep its form"),
    addEventListener: (_, listener) => {
      submit = listener;
    },
    querySelector: (selector) =>
      ({
        ".form-status": result,
        'button[type="submit"]': submitButton,
      })[selector],
    querySelectorAll: () => [email],
  };
  let provideToken;
  const globals = {
    document: {
      getElementById: (id) => (id === "newsletter-form" ? form : null),
      querySelectorAll: () => [],
      createElement: () => ({}),
      head: { append: (script) => script.onload() },
    },
    location: { hostname: "barrels.gd" },
    window: {
      matchMedia: () => ({ matches: false }),
      turnstile: {
        render: (_, options) => {
          provideToken = options.callback;
          provideToken("mock-token");
          return "widget";
        },
        reset: () => provideToken("mock-token"),
      },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, name, saved);
      else delete globalThis[name];
    });
  }
  let respond;
  t.mock.method(globalThis, "fetch", () => respond());
  await import("./dist/forms.mjs");
  for (const failure of [
    new TypeError("Connection dropped"),
    new DOMException("Request timed out", "TimeoutError"),
    504,
    null,
  ]) {
    respond = () =>
      failure instanceof Error || failure instanceof DOMException
        ? Promise.reject(failure)
        : { status: failure ?? 422 };
    await submit({ preventDefault: noop });
    assert.equal(
      result.textContent,
      failure
        ? "We could not confirm your sign-up. You can try again."
        : "Your sign-up was not sent. Check the email address and try again."
    );
    assert.equal(email.value, "weather@example.com");
  }
});

test("homepage fills have inset focus and the send buttons use green roles", () => {
  const css = read("home.css");
  const foot = declarationsFor(css, ".band-foot a:focus-visible");
  assert.ok(
    foot.some(
      ({ prop, value }) =>
        prop === "outline" && value.includes("var(--barrels-print)")
    )
  );
  assert.ok(
    foot.some(
      ({ prop, value }) => prop === "outline-offset" && value.startsWith("-")
    )
  );
  const cssTokens = read("tokens.css");
  const light = hexTokens(cssTokens.match(LANE_BLOCK)?.[1] ?? "");
  const dark = {
    ...light,
    ...hexTokens(cssTokens.match(DARK_BLOCK)?.[1] ?? ""),
  };
  for (const tokens of [light, dark]) {
    assert.equal(tokens["barrels-color-green"], "#5fd68a");
    assert.equal(tokens["barrels-color-on-green"], "#06230f");
    assert.ok(
      contrast(
        tokens["barrels-color-green"],
        tokens["barrels-color-on-green"]
      ) >= 4.5
    );
  }
  const business = declarationsFor(css, ".band-business").flat();
  assert.ok(
    business.some(({ value }) => value === "var(--barrels-color-green)"),
    "the business row is green"
  );
  const soon = declarationsFor(css, ".soon-panel").flat();
  assert.ok(
    soon.some(({ value }) => value === "var(--barrels-sky)"),
    "the Coming soon panel is light blue"
  );
});

test("manual warning retries keep the last warning and announce each result once", async () => {
  const first = warningAnswer(liveAlert("Surf", "Moderate"));
  const failure = { ...first, alerts: null };
  const {
    snapshots: [failed, , busy, repeatPress, failedRetry, recovered],
  } = await forecastPage({
    ...first,
    late: failure,
    steps: [
      { event: "tick", answers: failure },
      { event: "focusRetry" },
      { event: "click", answers: { ...first, alerts: "slow" } },
      { event: "click" },
      { event: "release", answers: failure },
      { event: "click", answers: first },
    ],
  });
  assert.ok(busy.retryBusy);
  assert.ok(busy.retryFocused);
  assert.deepEqual(busy.interval, [30_000]);
  assert.deepEqual(busy.feedReads, [...failed.feedReads, "alerts"]);
  assert.deepEqual(repeatPress.feedReads, busy.feedReads);
  assert.deepEqual(busy.headlines, ["Surf"]);
  assert.equal(busy.announcementWrites, failed.announcementWrites);
  assert.deepEqual(failedRetry.headlines, busy.headlines);
  assert.equal(failedRetry.listWrites, failed.listWrites);
  assert.equal(failedRetry.status, "Weather warnings could not be checked.");
  assert.match(failedRetry.note, NEWEST_FAILED);
  assert.ok(!failedRetry.title.includes("in force"));
  assert.ok(!failedRetry.retryHidden);
  assert.ok(!failedRetry.retryBusy);
  assert.equal(failedRetry.reads, busy.reads);
  assert.equal(failedRetry.announcementWrites, failed.announcementWrites + 1);
  assert.ok(recovered.retryHidden);
  assert.ok(recovered.tileFocused);
  assert.equal(
    recovered.announcementWrites,
    failedRetry.announcementWrites + 1
  );
});

test("automatic warning checks keep retry focus and queue one announced press", async () => {
  const quiet = warningAnswer();
  const failure = { ...quiet, alerts: null };
  const {
    snapshots: [manual, , running, pressed, , unchanged, recovered, blurred],
  } = await forecastPage({
    ...failure,
    late: failure,
    steps: [
      { event: "click" },
      { event: "focusRetry" },
      { event: "tick", answers: { ...quiet, alerts: "slow" } },
      { event: "click" },
      { event: "click" },
      { event: "release", answers: failure },
      { event: "tick", answers: quiet },
      { event: "blur" },
    ],
  });
  assert.ok(running.retryBusy);
  assert.ok(running.retryFocused);
  assert.deepEqual(pressed.feedReads, running.feedReads);
  assert.equal(unchanged.reads, running.reads + 1);
  assert.equal(unchanged.announcementWrites, manual.announcementWrites + 1);
  assert.ok(unchanged.retryFocused);
  assert.ok(!unchanged.retryBusy);
  assert.equal(recovered.announcementWrites, unchanged.announcementWrites + 1);
  assert.ok(recovered.retryFocused);
  assert.ok(!recovered.retryHidden);
  assert.ok(blurred.retryHidden);
});

test("when only the forecast failed, retry reads both feeds and announces both results", async () => {
  const first = warningAnswer(liveAlert("Surf", "Moderate"));
  const {
    snapshots: [recovered, unchanged],
  } = await forecastPage({
    ...first,
    forecast: null,
    steps: [{ event: "click", answers: first }, { event: "tick" }],
  });
  assert.deepEqual(recovered.feedReads, [
    "forecast",
    "alerts",
    "forecast",
    "alerts",
  ]);
  assert.ok(recovered.announcement.startsWith("Weather warnings in force. "));
  assert.equal(recovered.forecastAnnouncement, "Forecast updated.");
  assert.ok(recovered.announcement.includes("Surf"));
  assert.deepEqual(recovered.headlines, ["Surf"]);
  assert.equal(unchanged.announcementWrites, recovered.announcementWrites);
});

test("a press announces warnings while its forecast is still being read", async () => {
  const first = warningAnswer();
  const storm = warningAnswer(liveAlert("Storm at sea", "Extreme"));
  const {
    snapshots: [warnings, forecast],
  } = await forecastPage({
    ...first,
    forecast: null,
    late: storm,
    steps: [
      { event: "click", answers: { ...storm, forecast: "slow" } },
      { event: "release", feed: "forecast" },
    ],
  });
  assert.ok(warnings.announcement.includes("Storm at sea"));
  assert.equal(warnings.forecastAnnouncementWrites, 0);
  assert.ok(warnings.retryBusy);
  assert.equal(forecast.announcementWrites, warnings.announcementWrites);
  assert.equal(forecast.forecastAnnouncement, "Forecast updated.");
  assert.equal(forecast.forecastAnnouncementWrites, 1);
  assert.ok(!forecast.retryBusy);
});

test("presses on a slow line never hold back a warning that has arrived", async () => {
  const quiet = warningAnswer();
  const storm = warningAnswer(liveAlert("Storm at sea", "Extreme"));
  const press = { event: "click", elapsed: 2000 };
  const arrives = { event: "release", answers: { ...storm, alerts: "slow" } };
  const { snapshots } = await forecastPage({
    ...quiet,
    alerts: null,
    late: storm,
    steps: [
      { event: "click", answers: { ...storm, alerts: "slow" } },
      press,
      press,
      arrives,
      press,
      arrives,
    ],
  });
  assert.deepEqual(snapshots[3].headlines, ["Storm at sea"]);
  assert.equal(snapshots[2].reads, snapshots[0].reads);
});

test("a press during an automatic check keeps the warning on its way", async () => {
  const first = warningAnswer();
  const storm = warningAnswer(liveAlert("Storm at sea", "Extreme"));
  const {
    snapshots: [, , arrived],
  } = await forecastPage({
    ...first,
    alerts: null,
    late: storm,
    steps: [
      { event: "tick", elapsed: 30_000, answers: { ...first, alerts: "slow" } },
      { event: "click" },
      { event: "release", answers: { ...first, alerts: null } },
    ],
  });
  assert.deepEqual(arrived.headlines, ["Storm at sea"]);
  assert.equal(arrived.reads, 3);
});

for (const presses of [1, 3]) {
  test(`forecast failures cannot postpone warnings with ${presses} near-due presses`, async () => {
    const quiet = { ...warningAnswer(), forecast: null };
    const warning = {
      ...warningAnswer(liveAlert("Storm since the last check", "Extreme")),
      forecast: null,
    };
    const probes = Array.from({ length: 9 }, () => ({
      event: "tick",
      elapsed: 30_000,
    }));
    const nearDue = { event: "click", elapsed: 29_999 };
    const steps = [
      { event: "tick", elapsed: 30_000 },
      ...probes,
      { ...nearDue, answers: { ...warning, alerts: "slow" } },
      { event: "click" },
      { event: "release", answers: warning },
    ];
    for (let press = 1; press < presses; press += 1)
      steps.push(...probes, nearDue);
    steps.push(...probes, { event: "tick", elapsed: 30_000 });
    const page = await forecastPage({ ...quiet, late: warning, steps });
    const [before, pending, duplicate, appeared] = page.snapshots.slice(
      probes.length
    );
    assert.match(before.status, NO_WARNINGS);
    assert.equal(pending.status, "See the Alert hub for current warnings.");
    assert.doesNotMatch(pending.announcement, NO_WARNINGS);
    assert.deepEqual(duplicate.feedReads, pending.feedReads);
    assert.deepEqual(appeared.headlines, ["Storm since the last check"]);
    assert.match(appeared.forecastAnnouncement, NO_FORECAST);
    assert.ok(appeared.announcement.includes("Storm since the last check"));
    const expected = [
      0,
      30_000,
      ...Array.from({ length: presses }, (_, i) => 30_000 + (i + 1) * 299_999),
    ];
    assert.deepEqual(page.warningReadTimes, [
      ...expected,
      expected.at(-1) + 300_000,
    ]);
    const gaps = page.warningReadTimes
      .slice(1)
      .map((time, index) => time - page.warningReadTimes[index]);
    assert.ok(Math.max(...gaps) <= 300_000);
    // The next automatic check clears an old forecast result.
    assert.equal(page.snapshots.at(-1).forecastAnnouncement, "");
  });
}

test("a check queued during a press still announces the forecast and fresh warnings", async () => {
  const first = warningAnswer();
  const fresh = warningAnswer(liveAlert("New storm", "Extreme"));
  const {
    snapshots: [pending, queued, answered],
  } = await forecastPage({
    ...first,
    forecast: null,
    late: first,
    steps: [
      { event: "click", answers: { ...first, alerts: "slow" } },
      { event: "focus", elapsed: 100, wall: 700_000 },
      { event: "release", answers: fresh },
    ],
  });
  assert.deepEqual(queued.feedReads, pending.feedReads);
  assert.equal(answered.forecastReads, 2);
  assert.deepEqual(answered.headlines, ["New storm"]);
  assert.equal(answered.forecastAnnouncement, "Forecast updated.");
  assert.ok(answered.announcement.includes("New storm"));
  assert.equal(answered.announcementWrites, queued.announcementWrites + 1);
});

test("a queued press reads a good forecast that ages past 30 minutes", async () => {
  const first = warningAnswer();
  const fresh = warningAnswer(liveAlert("New storm", "Extreme"));
  const {
    snapshots: [press, queued, answered],
  } = await forecastPage({
    ...first,
    alerts: null,
    late: first,
    steps: [
      {
        event: "click",
        elapsed: 30 * 60_000 - 100,
        answers: { ...first, alerts: "slow" },
      },
      { event: "focus", elapsed: 101 },
      { event: "release", answers: fresh },
    ],
  });
  assert.equal(press.forecastReads, 1);
  assert.deepEqual(queued.feedReads, press.feedReads);
  assert.equal(answered.forecastReads, 2);
  assert.equal(answered.forecastAnnouncement, "Forecast updated.");
  assert.ok(answered.announcement.includes("New storm"));
});

test("warnings get a quick retry even after a persistent forecast failure used its own", async () => {
  const quiet = { ...warningAnswer(), forecast: null };
  const bothFail = { ...quiet, alerts: null };
  const { snapshots } = await forecastPage({
    ...quiet,
    steps: [
      { event: "tick", elapsed: 30_000 },
      { event: "tick", answers: bothFail },
      { event: "tick", elapsed: 29_999 },
      { event: "tick", elapsed: 1 },
      { event: "tick", elapsed: 30_000 },
      { event: "tick", elapsed: 270_000, answers: quiet },
      { event: "tick", answers: bothFail },
      { event: "tick", elapsed: 30_000, answers: quiet },
    ],
  });
  assert.deepEqual(
    snapshots.map(({ reads }) => reads),
    [2, 3, 3, 4, 4, 5, 6, 7]
  );
  assert.match(snapshots.at(-1).status, NO_WARNINGS);
  assert.ok(snapshots.at(-1).unavailable);
});

test("a next moment gets one extra check even when the feed and site time repeat", async () => {
  const coming = liveAlert("Later", "Severe");
  coming.info[0].effective = "2027-01-01T13:16:00Z";
  const first = warningAnswer(coming);
  const {
    snapshots: [probe, early, due, again],
  } = await forecastPage({
    ...first,
    steps: [
      { event: "tick", elapsed: 30_000 },
      { event: "tick", elapsed: 30_000 },
      { event: "tick", elapsed: 5000 },
      { event: "tick", elapsed: 30_000 },
    ],
  });
  assert.deepEqual(
    [probe.reads, early.reads, due.reads, again.reads],
    [1, 1, 2, 2]
  );
  assert.equal(due.forecastReads, 1);
  assert.equal(again.announcementWrites, early.announcementWrites);
});

test("after sleep or a wall-clock jump, a pending check withdraws calm without announcing", async () => {
  const first = warningAnswer();
  const {
    snapshots: [waking, refreshed, back],
  } = await forecastPage({
    ...first,
    late: { alerts: first.alerts },
    steps: [
      {
        event: "focus",
        elapsed: 100,
        wall: 700_000,
        answers: { ...first, alerts: "slow" },
      },
      { event: "release", answers: first },
      { event: "focus", elapsed: 100, wall: -500_000 },
    ],
  });
  assert.equal(waking.reads, 2);
  assert.equal(waking.status, "See the Alert hub for current warnings.");
  assert.doesNotMatch(waking.announcement, NO_WARNINGS);
  assert.equal(refreshed.status, "No active warnings from GMS.");
  assert.equal(refreshed.announcementWrites, waking.announcementWrites);
  assert.equal(back.reads, 3);
  assert.equal(back.forecastReads, 1);
});

test("automatic checks reuse a good forecast for 30 minutes and retry a failure", async () => {
  const first = warningAnswer();
  const {
    snapshots: [fresh, due, retried],
  } = await forecastPage({
    ...first,
    steps: [
      {
        event: "tick",
        elapsed: 25 * 60_000,
        answers: { ...first, forecast: null },
      },
      { event: "tick", elapsed: 5 * 60_000 },
      { event: "tick", answers: first },
    ],
  });
  assert.deepEqual(
    [fresh.forecastReads, due.forecastReads, retried.forecastReads],
    [1, 2, 3]
  );
  assert.match(due.line, NO_FORECAST);
  assert.ok(!retried.unavailable);
});
