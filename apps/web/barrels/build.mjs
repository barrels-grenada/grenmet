import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { argv, env } from "node:process";
import { withStagingAddresses } from "../../../packages/ui/src/lib/staging-address.ts";
import { withCspReporting } from "../../../scripts/ops/csp-report-headers.mjs";
import { apiOriginFor, cspForApi, isTestBuild } from "./api-origin.mjs";
import {
  appIcon,
  assertStoreCatalogue,
  homeSoonApps,
  iconHtml,
  loadCatalogue,
  loadSharedHeader,
  renderBackdrop,
  renderSearchBackdrop,
  renderStore,
  renderTitleBackdrop,
  SELF_ID,
} from "./store.build.mjs";
import { versionAssets } from "./versions.build.mjs";

const directory = new URL("./", import.meta.url);
const foundation = readFileSync(
  new URL("../../../packages/ui/src/styles/globals.css", directory),
  "utf8"
);
const tokens = foundation.match(/:root\s*\{([\s\S]*?)\n {2}\}/u)?.[1];
if (!tokens) throw new Error("Shared UI token declarations were not found");
const output = new URL("dist/", directory);
// A test copy links to the staging apps, so that nobody books or buys for real.
const forThisBuild = isTestBuild(env) ? withStagingAddresses : (text) => text;
mkdirSync(output, { recursive: true });

// Pages are source HTML. Shared partials are included at build time so the
// header, footer and privacy card are written once.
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
const partials = Object.fromEntries(
  ["site-footer", "privacy"].map((name) => [
    name,
    readFileSync(new URL(`partials/${name}.html`, directory), "utf8").trimEnd(),
  ])
);
// A robots meta tag that carries noindex, whatever the attribute order or case.
export const NOINDEX_ROBOTS =
  /<meta\b(?=[^>]*\bname=["']robots["'])(?=[^>]*\bcontent=["'][^"']*\bnoindex\b)[^>]*>/iu;
// Turnstile site key (public), the first argument: vercel.json passes
// $NEXT_PUBLIC_TURNSTILE_SITE_KEY from the Vercel project. Empty or absent
// builds a site with no widget and no token. Read here, before the store, because
// the Notify me forms depend on it (#2495).
const siteKey = (argv[2] ?? "").trim();
// The store sections of the home page, from the shared app catalogue.
const appCatalogue = await loadCatalogue();
assertStoreCatalogue(appCatalogue);
// Without a site key the API refuses every Notify me attempt (Turnstile is
// enforced), so the build leaves the forms out and the cards keep their link.
const notify = siteKey !== "";
if (!notify)
  process.emitWarning(
    "NEXT_PUBLIC_TURNSTILE_SITE_KEY is empty; Notify me forms are not built, and the coming-soon cards link to the newsletter instead.",
    "BuildWarning"
  );
// The status page names a Notify me app from this map (#2645), id to catalogue
// name, so it never shows a raw query value.
writeFileSync(
  new URL("app-names.mjs", output),
  `export const APP_NAMES = ${JSON.stringify(
    Object.fromEntries(appCatalogue.apps.map(({ id, name }) => [id, name]))
  )};\n`
);
partials.store = renderStore(appCatalogue, { notify });
// The shared Barrels header (ADR-0087), drawn by the same module the React
// apps use. The grid lists the live apps that have an address.
const { renderBarrelsMarkHtml, renderSharedHeaderHtml } =
  await loadSharedHeader();
partials["site-footer"] = partials["site-footer"].replace(
  "<!-- @brand-mark -->",
  renderBarrelsMarkHtml()
);
partials.backdrop = renderBackdrop();
partials["title-backdrop"] = renderTitleBackdrop();
partials["search-backdrop"] = renderSearchBackdrop();
partials["site-header"] = `<a class="skip-link" href="#main">Skip to content</a>
${renderSharedHeaderHtml({
  accountHref: "https://account.barrels.gd",
  apps: appCatalogue.apps
    .filter(
      (app) =>
        app.status === "live" &&
        app.url &&
        app.id !== SELF_ID &&
        new URL(app.url).hostname.endsWith("barrels.gd")
    )
    .map(({ id, name, url }) => ({ iconHtml: appIcon(id), name, url })),
  brand: { kind: "barrels" },
  homeHref: "/",
  // Plain, not encoded, so a test copy can point it at the staging addresses.
  signInHref: "https://auth.barrels.gd/?returnTo=https://barrels.gd/",
})}\n<script src="/shared-header.mjs" type="module"></script>`;
const ICON_PARTIAL = /^icon-([a-z]+)-([a-z]+)$/u;
const publicUrls = [];
const indexablePages = [];
for (const page of PAGES) {
  const html = readFileSync(new URL(page, directory), "utf8").replace(
    /<!-- @(?:include )?([\w-]+) -->/gu,
    (_, name) => {
      // An app picture: <!-- @icon-calendar-deep --> (icon, then tone).
      const [, icon, tone] = name.match(ICON_PARTIAL) ?? [];
      if (icon) return iconHtml({ icon, tone });
      if (!(name in partials)) throw new Error(`Unknown partial: ${name}`);
      return partials[name];
    }
  );
  const target = new URL(page, output);
  mkdirSync(new URL("./", target), { recursive: true });
  writeFileSync(target, forThisBuild(html));
  // Indexable pages are the ones without noindex; their canonical is the
  // sitemap entry, so the two can never disagree.
  if (!NOINDEX_ROBOTS.test(html)) {
    const canonical = html.match(
      /<link href="(https:\/\/barrels\.gd\/[^"]*)" rel="canonical">/u
    )?.[1];
    if (!canonical)
      throw new Error(
        `${page} is indexable but has no barrels.gd canonical link`
      );
    publicUrls.push(canonical);
    indexablePages.push({ page, html, canonical });
  }
}
writeFileSync(
  new URL("sitemap.xml", output),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${publicUrls
    .map((url) => `  <url><loc>${url}</loc></url>`)
    .join("\n")}\n</urlset>\n`
);
// llms.txt (llmstxt.org): a plain Markdown map of the site for AI assistants
// and answer engines. It is generated from the pages themselves (titles,
// descriptions, the products cards and the services JSON-LD) so it can never
// say something the site does not.
const TAG = /<[^>]+>/gu;
const AMP = /&amp;/gu;
const MDASH = /&mdash;/gu;
const QUOTE = /&quot;/gu;
const APOSTROPHE = /&#39;|&apos;/gu;
const SPACES = /\s+/gu;
const DESCRIPTION = /<meta\s+content="([^"]+)"\s+name="description"/u;
const TITLE = /<title>([^<]+)<\/title>/u;
const JSON_LD = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/u;
const ANGLE = /[<>]/gu;
// Plain text for llms.txt: tags removed until none are left and any stray
// angle bracket dropped, then entities decoded with &amp; last so an encoded
// entity is never decoded twice.
const decode = (text) => {
  let plain = text;
  for (let previous = ""; previous !== plain; ) {
    previous = plain;
    plain = plain.replace(TAG, "");
  }
  return plain
    .replace(ANGLE, "")
    .replace(MDASH, "—")
    .replace(QUOTE, '"')
    .replace(APOSTROPHE, "'")
    .replace(AMP, "&")
    .replace(SPACES, " ")
    .trim();
};
const metaDescription = (html, page) => {
  const description = html.match(DESCRIPTION)?.[1];
  if (!description)
    throw new Error(`llms.txt needs a description meta tag on ${page}`);
  return decode(description);
};
const pageOf = (name) => {
  const found = indexablePages.find(({ page }) => page === name);
  if (!found) throw new Error(`llms.txt needs the indexable page ${name}`);
  return found;
};
// Apps come from the shared catalogue, like the store. Only apps on a Barrels
// host are listed: client websites stay out of llms.txt.
const listedApps = appCatalogue.apps.filter(
  (app) =>
    app.id !== SELF_ID &&
    !(app.url && !new URL(app.url).hostname.endsWith("barrels.gd"))
);
const liveProducts = listedApps
  .filter((app) => app.status === "live" && app.url)
  .map(({ name, summary, url }) => ({ name, summary: summary ?? "", url }));
// Only the coming-soon apps the home page shows.
const soonProducts = homeSoonApps(appCatalogue);
const serviceGraph = JSON.parse(
  pageOf("services/index.html").html.match(JSON_LD)?.[1] ?? "null"
);
const catalog = [serviceGraph, ...(serviceGraph?.["@graph"] ?? [])].find(
  (node) => node?.["@type"] === "OfferCatalog"
);
const services = (catalog?.itemListElement ?? []).map(
  ({ itemOffered }) => itemOffered
);
if (services.length === 0)
  throw new Error("llms.txt could not read the services catalogue");
const home = pageOf("index.html");
const llms = [
  "# Barrels Grenada",
  "",
  `> ${metaDescription(home.html, home.page)}`,
  "",
  "## Pages",
  "",
  ...indexablePages.map(
    ({ page, html, canonical }) =>
      `- [${decode(html.match(TITLE)?.[1] ?? canonical)}](${canonical}): ${metaDescription(html, page)}`
  ),
  "",
  "## Live apps",
  "",
  ...liveProducts.map(({ name, summary, url }) =>
    summary ? `- [${name}](${url}): ${summary}` : `- [${name}](${url})`
  ),
  "",
  "## Services",
  "",
  ...services.map(({ name, description }) =>
    `- ${name}: ${description ?? ""}`.trimEnd()
  ),
  "",
  "## Optional",
  "",
  `- Coming soon (no public site yet): ${soonProducts.map(({ name }) => name).join(", ")}`,
  "",
];
writeFileSync(new URL("llms.txt", output), forThisBuild(llms.join("\n")));

writeFileSync(
  new URL("turnstile-config.mjs", output),
  `export const TURNSTILE_SITE_KEY = ${JSON.stringify(siteKey)};\n`
);
// The API origin, production only for the production branch (#2183).
const apiOrigin = apiOriginFor(env);
writeFileSync(
  new URL("api-config.mjs", output),
  `export const API_ORIGIN = ${JSON.stringify(apiOrigin)};\n`
);
// Brand assets (#2475): the cask mark and lockup, the icons and the
// self-hosted Manrope file. The CSP allows fonts and images from 'self' only.
const BRAND_ASSETS = [
  "favicon.svg",
  "apple-touch-icon.png",
  "brand/mark.svg",
  "brand/mark-dark.svg",
  "brand/mark-white.svg",
  "brand/lockup.svg",
  "brand/lockup-dark.svg",
  "brand/app-icon.svg",
  "fonts/manrope-latin-wght.woff2",
  "fonts/manrope-LICENSE.txt",
];
for (const file of [
  "style.css",
  "home.css",
  "store.mjs",
  "circles.mjs",
  "shared-header.mjs",
  "analytics.mjs",
  "forms.mjs",
  "form-logic.mjs",
  "forecast.mjs",
  "forecast-logic.mjs",
  "favicon.ico",
  ...BRAND_ASSETS,
]) {
  const target = new URL(file, output);
  mkdirSync(new URL("./", target), { recursive: true });
  const from = new URL(file, directory);
  if (file.endsWith(".mjs"))
    writeFileSync(target, forThisBuild(readFileSync(from, "utf8")));
  else copyFileSync(from, target);
}

// Reuse the public apps' consent policy, Google transport and signed-in read
// without a framework.
const library = new URL("../../../packages/ui/src/lib/", directory);
const catalogue = JSON.parse(
  readFileSync(new URL("service-catalogue.json", library), "utf8")
);
catalogue.services = catalogue.services.filter(
  (service) => service.id === "barrels"
);
for (const module of [
  "analytics-policy",
  "consent",
  "google-analytics",
  "header-person",
]) {
  const source = readFileSync(new URL(`${module}.ts`, library), "utf8").replace(
    'import catalogue from "./service-catalogue.json";',
    `const catalogue = ${JSON.stringify(catalogue)};`
  );
  writeFileSync(new URL(`${module}.js`, output), stripTypeScriptTypes(source));
}
// tokens.css: the shared UI tokens (spacing and the type scale), then the
// Barrels lane's own colour and type tokens, light and dark. Resolve the
// package's style export from its scope so this static build needs no install.
const fromUi = createRequire(
  new URL("../../../packages/ui/package.json", directory)
);
const brandTokens = readFileSync(
  fromUi.resolve("@barrelsgd/ui/styles/barrels"),
  "utf8"
);
writeFileSync(
  new URL("tokens.css", output),
  `:root {${tokens}\n}\n${brandTokens}`
);
// Last of the files that pages load: their links carry a version from here on.
versionAssets(output, PAGES);
// Cloudflare Pages redirects. The products page became the store home
// (#2475), so its old address keeps working.
writeFileSync(
  new URL("_redirects", output),
  ["/products / 301", "/products/ / 301", ""].join("\n")
);
writeFileSync(
  new URL("robots.txt", output),
  "User-agent: *\nAllow: /\n\nSitemap: https://barrels.gd/sitemap.xml\n"
);

// Cloudflare Pages reads response headers from `_headers` in the output. They
// are generated from vercel.json so both hosts serve the same policy while the
// site moves (docs/operations/vercel-exit-plan.md); Vercel ignores this file.
const { headers } = JSON.parse(
  readFileSync(new URL("vercel.json", directory), "utf8")
);
const headerRules = headers.map((rule) => {
  // Only the catch-all is translated; any other Vercel pattern would mean
  // something different on Pages, so refuse it rather than guess.
  if (rule.source !== "/(.*)") {
    throw new Error(`No Pages equivalent written for source ${rule.source}`);
  }
  const path = "/*";
  const lines = rule.headers.map(
    (header) =>
      `  ${header.key}: ${
        header.key === "Content-Security-Policy"
          ? cspForApi(header.value, apiOrigin)
          : header.value
      }`
  );
  return [path, ...lines, ""].join("\n");
});
// The policy names no report address until there is a report intake of our own
// (#2348). No Sentry SDK runs on this site.
writeFileSync(
  new URL("_headers", output),
  withCspReporting(headerRules.join("\n"))
);
