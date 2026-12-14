// The barrels.gd store (#2475, #2701), rendered at build time from the one
// shared app catalogue in packages/ui. Nothing here ships to the browser:
// build.mjs writes the HTML into the home page.
//
// The catalogue is TypeScript. Node 24 strips the types (the same
// `stripTypeScriptTypes` build.mjs already uses for the analytics modules), so
// the catalogue stays the single source and no package or generated copy is
// needed. app-status.ts is inlined in place of its import, because a module
// loaded from a data: URL cannot resolve a relative import.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const library = new URL("../../../packages/ui/src/lib/", import.meta.url);
const source = (name) => readFileSync(new URL(name, library), "utf8");
const STATUS_IMPORT = /import\s*\{[^}]*\}\s*from\s*"\.\/app-status";/u;

export async function loadCatalogue() {
  const catalogueSource = source("app-catalogue.ts");
  if (!STATUS_IMPORT.test(catalogueSource))
    throw new Error("app-catalogue.ts no longer imports ./app-status");
  const combined = stripTypeScriptTypes(
    catalogueSource.replace(STATUS_IMPORT, source("app-status.ts"))
  );
  const module = await import(
    `data:text/javascript,${encodeURIComponent(combined)}`
  );
  return {
    apps: module.publicApps(),
    categories: module.APP_CATEGORIES,
    status: module.APP_STATUS,
  };
}

// The shared header module (packages/ui `lib/shared-header.ts`) imports
// nothing, so its types are stripped and it loads as it is.
export async function loadSharedHeader() {
  const stripped = stripTypeScriptTypes(source("shared-header.ts"));
  return await import(`data:text/javascript,${encodeURIComponent(stripped)}`);
}

// Tile colours: the launcher's semantic colour per app (`launcherAppMeta` in
// app-launcher.ts, which imports React icons and cannot be loaded here), read
// from its source and mapped onto the Barrels lane tokens in style.css.
// Any app the launcher does not know gets the neutral tile.
const LAUNCHER_COLOUR =
  /^ {2}(?:"([\w-]+)"|([\w-]+)): \{\s*colour: "bg-([\w-]+)/gmu;
const TILE_FOR_COLOUR = {
  primary: "blue",
  info: "blue",
  success: "green",
  destructive: "red",
  warning: "ink",
};
export function launcherTiles() {
  const tiles = {};
  for (const [, quoted, bare, colour] of source("app-launcher.ts").matchAll(
    LAUNCHER_COLOUR
  ))
    tiles[quoted ?? bare] = TILE_FOR_COLOUR[colour] ?? "mist";
  return tiles;
}

// Simple line glyphs (24 by 24, stroked with currentColor), one per category
// with a few per-app ones. Plain shapes, no emoji and no icon package.
const GLYPHS = {
  ticket:
    '<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/><path d="M14 7v10"/>',
  calendar:
    '<rect height="15" rx="2" width="16" x="4" y="5"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  bag: '<path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  cloud:
    '<path d="M7 18h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.5 3.5 0 0 0 7 18z"/>',
  plane: '<path d="M3 14l18-6-6 13-3-6z"/>',
  people:
    '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 5a3 3 0 0 1 0 6M18 14a6 6 0 0 1 3 6"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  news: '<rect height="16" rx="2" width="16" x="4" y="4"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  health: '<path d="M10 4h4v6h6v4h-6v6h-4v-6H4v-4h6z"/>',
  bars: '<path d="M8 6h8M5 12h14M8 18h8"/>',
  briefcase:
    '<rect height="12" rx="2" width="18" x="3" y="8"/><path d="M9 8V5h6v3"/>',
  scan: '<path d="M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4M4 12h16"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
  book: '<path d="M5 4h10a4 4 0 0 1 4 4v12H9a4 4 0 0 1-4-4z"/><path d="M9 20V8"/>',
};
const CATEGORY_GLYPH = {
  events: "ticket",
  bookings: "calendar",
  commerce: "bag",
  weather: "cloud",
  airport: "plane",
  people: "people",
  account: "person",
  news: "news",
  health: "health",
  barrels: "bars",
  clients: "briefcase",
};
const APP_GLYPH = { printix: "scan", "alert-hub": "alert", docs: "book" };
const glyphName = (app) =>
  APP_GLYPH[app.id] ?? CATEGORY_GLYPH[app.category] ?? "bars";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const ESCAPABLE = /[&<>"]/gu;
const escapeHtml = (text) => String(text).replace(ESCAPABLE, (c) => ESCAPES[c]);

// The store is barrels.gd itself, so its own catalogue entry is not listed.
export const SELF_ID = "barrels-home";
// The featured strip leads with this app (ADR-0072: the home page leads with
// weather). Its headline is store copy; the other apps use their category.
export const FEATURED = {
  id: "weather",
  headline: "Know before you step outside",
};
export const EMPTY_MESSAGE = "Nothing here yet";
// Notify me (#2475, #2495). Without JavaScript the link takes people to the
// newsletter sign-up on this page. With JavaScript forms.mjs opens the inline
// Notify me form on the card instead; the link is the no-JS fallback only.
export const NOTIFY_HREF = "#newsletter";

// Shelves (#2701): each shelf shows the live apps for one audience, or for the
// weather service. An app may sit on more than one shelf and may also be in the
// featured strip; the listing "Available now" gives every app exactly once.
export const SHELVES = [
  {
    id: "for-you",
    title: "For you",
    pick: (app) => app.audiences.includes("personal"),
  },
  {
    id: "for-business",
    title: "For your business",
    pick: (app) => app.audiences.includes("business"),
  },
];

// The links of the store nav, in page order. Each id is a section on the page.
// The weather shelf was dropped (#2746 review): its three apps already sit in
// the featured strip, in "For you" and in the Weather group of the listing.
const SECTION_LINKS = [
  ["featured", "Featured"],
  ["for-you", "For you"],
  ["for-business", "For your business"],
  ["available", "Available now"],
  ["coming-soon", "Coming soon"],
];

/** Fail the build on a catalogue the store cannot show honestly. */
export function assertStoreCatalogue({ apps }) {
  const listed = apps.filter((app) => app.id !== SELF_ID);
  if (!listed.some((app) => app.status === "live"))
    throw new Error("The app catalogue has no live apps for the store");
  if (!listed.some((app) => app.id === FEATURED.id && app.url))
    throw new Error(`The featured app ${FEATURED.id} is missing or has no url`);
  for (const app of apps)
    if (app.url && !app.url.startsWith("https://"))
      throw new Error(`${app.id} url is not https: ${app.url}`);
}

const tile = (app, tiles) =>
  `<span aria-hidden="true" class="app-tile app-tile-${tiles[app.id] ?? "neutral"}"><svg focusable="false" viewBox="0 0 24 24">${
    GLYPHS[glyphName(app)]
  }</svg></span>`;
const summary = (app) =>
  app.summary ? `<p>${escapeHtml(app.summary)}</p>` : "";
const searchText = (app, label) =>
  escapeHtml(`${app.name} ${app.summary ?? ""} ${label}`.toLowerCase());
const labelOf = (categories, id) =>
  categories.find((category) => category.id === id)?.label ?? "";
// The action word: a phone app is installed, a website is opened (owner, #2701).
const verb = (app) => (app.kind === "pwa" ? "Install" : "Open");

const liveRow = (
  app,
  label,
  tiles
) => `<li class="app-row" data-app-id="${escapeHtml(app.id)}" data-search="${searchText(app, label)}">
${tile(app, tiles)}
<div class="app-text"><h4>${escapeHtml(app.name)}</h4>${summary(app)}</div>
${
  // A live app whose address the catalogue does not give gets no button
  // rather than a guessed link.
  app.url
    ? `<a class="button-link app-action" href="${escapeHtml(app.url)}">${verb(app)}<span class="visually-hidden"> ${escapeHtml(app.name)}</span></a>`
    : ""
}
</li>`;
// Notify me (#2495). The card's link opens the inline form (forms.mjs), which
// posts the address in the JSON body only, never in a URL. Its status line is
// the live region for the result. Without a Turnstile site key (notify false)
// there is no form, only the link to the newsletter: the API would refuse every
// attempt, so the card must not look like it can take one.
const notifyForm = (
  id,
  name
) => `<form class="notify-form" data-notify-form="${id}" hidden id="notify-${id}" novalidate>
<div class="field">
<label for="notify-${id}-email">Email address</label>
<input autocomplete="email" aria-describedby="notify-${id}-note" data-validate id="notify-${id}-email" maxlength="254" name="email" required type="email">
<p class="error" hidden id="notify-${id}-email-error"></p>
</div>
<p class="form-note" id="notify-${id}-note">We send a confirmation link first. Every email we send has an unsubscribe link.</p>
<div class="form-actions">
<button type="submit">Notify me<span class="visually-hidden"> about ${name}</span></button>
<button class="button-link-quiet" data-notify-close type="button">Close<span class="visually-hidden"> notify form for ${name}</span></button>
</div>
<p aria-live="polite" class="form-status" id="notify-${id}-status" role="status" tabindex="-1"></p>
</form>`;
const soonCard = (app, label, tiles, notify) => {
  const id = escapeHtml(app.id);
  const name = escapeHtml(app.name);
  const link = notify
    ? `<a aria-controls="notify-${id}" aria-expanded="false" class="button-link button-link-quiet" data-notify-open="${id}" href="${NOTIFY_HREF}" id="notify-open-${id}">Notify me<span class="visually-hidden"> about ${name}</span></a>`
    : `<a class="button-link button-link-quiet" href="${NOTIFY_HREF}">Notify me<span class="visually-hidden"> about ${name}</span></a>`;
  // The form stays inside its card (the Notify me tests read it there). While it
  // is open the card takes a full row of the grid, so the form opens beneath the
  // tile at full width (#2746 review).
  return `<li class="soon-card" data-app-id="${id}" data-search="${searchText(app, label)}">
${tile(app, tiles)}
<h4>${name}</h4>${summary(app)}
<p class="status status-soon">Coming soon</p>
${link}${notify ? notifyForm(id, name) : ""}
</li>`;
};

// One featured card: the app's name, its category (or the store headline for
// weather), its one line and the action. Only live apps with an address get one.
const featuredCard = (app, label, tiles) => {
  const headline = app.id === FEATURED.id ? FEATURED.headline : label;
  return `<article class="featured-card" data-app-id="${escapeHtml(app.id)}">
${tile(app, tiles)}
<p class="eyebrow">${escapeHtml(app.name)}</p>
<h3>${escapeHtml(headline)}</h3>
${summary(app)}
<p class="actions"><a class="button-link" href="${escapeHtml(app.url)}">${verb(app)} ${escapeHtml(app.name)}</a></p>
</article>`;
};

// A shelf tile. The link's name is the app's name only; the one line is
// attached with aria-describedby, and the action word sits beside the link.
// The link's stretched ::after (CSS) makes the whole tile the target.
const shelfItem = (shelfId, app, label, tiles) => {
  const id = escapeHtml(app.id);
  const line = app.summary
    ? `<span class="shelf-line" id="${escapeHtml(shelfId)}-${id}-line">${escapeHtml(app.summary)}</span>`
    : "";
  const describedBy = app.summary
    ? ` aria-describedby="${escapeHtml(shelfId)}-${id}-line"`
    : "";
  // As with the listing, an app with no address shows no action.
  const body = `<span class="shelf-name">${escapeHtml(app.name)}</span>`;
  const link = app.url
    ? `<a class="shelf-link" href="${escapeHtml(app.url)}"${describedBy}>${tile(app, tiles)}${body}</a>${line}<span class="shelf-state">${verb(app)}</span>`
    : `<span class="shelf-link shelf-static">${tile(app, tiles)}${body}</span>${line}`;
  return `<li class="shelf-item" data-app-id="${id}" data-search="${searchText(app, label)}">${link}</li>`;
};

const navIcon = (glyph) =>
  `<svg aria-hidden="true" class="nav-icon" focusable="false" viewBox="0 0 24 24">${GLYPHS[glyph]}</svg>`;
const navLink = (href, text, icon = "", extra = "") =>
  `<li><a href="${href}"${extra}>${icon}<span>${escapeHtml(text)}</span></a></li>`;

// The store nav: a left rail on desktop, a row that scrolls sideways on phones
// and tablets (CSS). Real links to the sections and to each catalogue category.
// The skip link comes first and moves the keyboard past the nav to the first
// featured card (the nav is a long list of links on desktop).
const navigation = (
  categories
) => `<a class="skip-link store-skip" href="#store-content">Skip the store sections</a>
<nav aria-label="Store sections" class="store-nav" id="store-nav">
<div class="store-nav-part">
<p class="store-nav-title">Sections</p>
<ul class="store-nav-list">
${SECTION_LINKS.map(([id, text]) => navLink(`#${id}`, text)).join("\n")}
</ul>
</div>
<div class="store-nav-part">
<p class="store-nav-title">Categories</p>
<ul class="store-nav-list">
${categories
  .map(({ id, label }) =>
    navLink(
      `#available-${id}`,
      label,
      navIcon(CATEGORY_GLYPH[id] ?? "bars"),
      ` data-nav-group="available-${escapeHtml(id)}"`
    )
  )
  .join("\n")}
</ul>
</div>
</nav>`;

// One group per catalogue category, in catalogue order. A category with no
// apps in this section still shows, with a plain message (owner rule, 3 Dec:
// never hide a section because it is empty).
// Categories with no apps (#2746 review) are not a heading and a gap each: they
// are one honest line, "Nothing here yet: ...", naming each empty category. The
// line stays on the page (owner rule: never hide an empty section). Each name
// is an anchor with the same id a heading would have had, so the nav can
// still point at it.
const groups = (section, apps, categories, render, listClass, layout) => {
  const filled = [];
  const empty = [];
  for (const category of categories) {
    if (apps.some((app) => app.category === category.id)) filled.push(category);
    else empty.push(category);
  }
  const blocks = filled.map(({ id, label }) => {
    const inGroup = apps.filter((app) => app.category === id);
    return `<div class="store-group" data-category="${escapeHtml(id)}">
<h3 id="${escapeHtml(`${section}-${id}`)}">${escapeHtml(label)}</h3>
<ul class="${listClass(inGroup.length)}">${inGroup.map((app) => render(app, label)).join("\n")}</ul>
</div>`;
  });
  if (empty.length > 0)
    blocks.push(
      `<p class="empty-categories">${EMPTY_MESSAGE}: ${empty
        .map(
          ({ id, label }) =>
            `<span class="empty-category" data-category="${escapeHtml(id)}" id="${escapeHtml(`${section}-${id}`)}">${escapeHtml(label)}</span>`
        )
        .join(", ")}</p>`
    );
  return `<div class="store-groups${layout ? ` ${layout}` : ""}">${blocks.join("\n")}</div>`;
};

// The featured strip: every live app with an address, the weather service
// first, each as a card. Cards scroll sideways; nothing advances on its own.
const featuredSection = (live, categories, tiles) => {
  const apps = live
    .filter((app) => app.url)
    .sort((a, b) => (b.id === FEATURED.id) - (a.id === FEATURED.id));
  const body =
    apps.length > 0
      ? `<ul aria-label="Featured apps" class="strip" data-strip id="featured-strip">
${apps
  .map(
    (app) =>
      `<li class="strip-item" data-search="${searchText(app, labelOf(categories, app.category))}">${featuredCard(app, labelOf(categories, app.category), tiles)}</li>`
  )
  .join("\n")}
</ul>`
      : `<p class="empty">${EMPTY_MESSAGE}</p>`;
  return `<section aria-labelledby="featured-title" class="section store-section" data-store-section="featured" id="featured">
<div class="section-head">
<h2 id="featured-title">Featured</h2>
<div class="strip-controls" data-strip-controls></div>
</div>
<p class="no-match" hidden>No apps match</p>
${body}
</section>`;
};

// The columns of a shelf's grid: the largest number up to `max` that divides the
// tile count, so every row is full and no column is bare (#2746 review). The
// CSS has a class for each count (shelf-md-N from 40rem, shelf-lg-N from 64rem).
export const shelfColumns = (count, max) => {
  if (count <= max) return count;
  // Never fewer than half the maximum: 7 tiles at 6 across is 6 and 1, not 7
  // stacked in one column.
  const floor = Math.max(2, Math.ceil(max / 2));
  for (let columns = max; columns >= floor; columns--)
    if (count % columns === 0) return columns;
  return max;
};

const shelfSection = (shelf, live, categories, tiles) => {
  const apps = live.filter(shelf.pick);
  const body =
    apps.length > 0
      ? `<ul class="shelf shelf-md-${shelfColumns(apps.length, 5)} shelf-lg-${shelfColumns(apps.length, 8)}">${apps
          .map((app) =>
            shelfItem(shelf.id, app, labelOf(categories, app.category), tiles)
          )
          .join("\n")}</ul>`
      : `<p class="empty">${EMPTY_MESSAGE}</p>`;
  return `<section aria-labelledby="${shelf.id}-title" class="section store-section" data-store-section="shelf" id="${shelf.id}">
<h2 id="${shelf.id}-title">${escapeHtml(shelf.title)}</h2>
<p class="no-match" hidden>No apps match</p>
${body}
</section>`;
};

/** The store sections of the home page. `notify` is false when the build has no Turnstile site key. */
export function renderStore(
  { apps, categories },
  tiles,
  { notify = true } = {}
) {
  const listed = apps.filter((app) => app.id !== SELF_ID);
  const live = listed.filter((app) => app.status === "live");
  const soon = listed.filter((app) => app.status === "soon");
  const emptyOr = (list, html) =>
    list.length > 0 ? html : `<p class="empty">${EMPTY_MESSAGE}</p>`;
  // The main listing: every app once, grouped by category.
  const listing = `<section aria-labelledby="available-title" class="section store-section" data-store-section="listing" id="available">
<h2 id="available-title">Available now</h2>
<p class="no-match" hidden>No apps match</p>
${emptyOr(
  live,
  groups(
    "available",
    live,
    categories,
    (app, label) => liveRow(app, label, tiles),
    () => "app-rows",
    "is-two"
  )
)}
</section>
<section aria-labelledby="soon-title" class="section store-section" data-store-section="listing" id="coming-soon">
<h2 id="soon-title">Coming soon</h2>
<p class="no-match" hidden>No apps match</p>
<p>Not ready yet. Notify me gets you an email when each app opens.</p>
${emptyOr(
  soon,
  groups(
    "soon",
    soon,
    categories,
    (app, label) => soonCard(app, label, tiles, notify),
    // The tiles fill the row by the width available (auto-fit in the CSS): one
    // column at 320, two at 390, six on a desktop row (#2746 review).
    () => "soon-cards",
    ""
  )
)}
</section>`;
  const shelves = SHELVES.map((shelf) =>
    shelfSection(shelf, live, categories, tiles)
  ).join("\n");
  return `<div class="store-layout">
${navigation(categories)}
<div class="store-main" id="store-content" tabindex="-1">
${featuredSection(live, categories, tiles)}
${shelves}
${listing}
</div>
</div>`;
}
