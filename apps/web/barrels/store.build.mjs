// The apps on the barrels.gd home page (#2475), rendered at build time from the
// one shared app catalogue in packages/ui: the bands, then "Coming soon".
// Nothing here ships to the browser: build.mjs writes the HTML into the page.
//
// The catalogue is TypeScript. Node 24 strips the types (the same
// `stripTypeScriptTypes` build.mjs already uses for the analytics modules), so
// the catalogue stays the single source and no package or generated copy is
// needed. app-status.ts is inlined in place of its import, because a module
// loaded from a data: URL cannot resolve a relative import.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { ICONS, PICTURES } from "./icons.build.mjs";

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

// The store is barrels.gd itself, so its own catalogue entry is not listed.
export const SELF_ID = "barrels-home";
// The home page leads with weather (ADR-0072).
export const LEAD_ID = "weather";
// Notify me (#2475, #2495). Without JavaScript the link takes people to the
// newsletter sign-up on this page. With JavaScript forms.mjs opens the inline
// Notify me form in the entry instead.
export const NOTIFY_HREF = "#newsletter";

// What the home page shows, in order (owner's choice, 27 Dec 2026). Names,
// addresses and statuses come from the catalogue; this list holds the band, the
// one line, the icon and the colour. The status decides the place: a live app
// is a tile in its band, a coming-soon app is a circle, and an app that is not
// listed is left out. So opening an app is one edit, in the catalogue.
// An entry with a `path` is a page of an app: it shows while that app is live.
// Four groups by what a visitor wants to do (owner decision, 30 Dec 2026).
export const AREAS = [
  {
    id: "news",
    title: "Weather and news",
    entries: [
      {
        app: "weather",
        icon: "weather",
        line: "Forecasts, observations and warnings",
        picture: "sky",
        tone: "sky",
      },
      {
        app: "alert-hub",
        icon: "alert",
        line: "Public warnings, map and history",
        tone: "night",
      },
      {
        app: "signal",
        icon: "news",
        line: "News and a daily briefing",
        tone: "paper",
      },
      {
        app: "elections",
        icon: "ballot",
        line: "Election coverage and history",
        tone: "coral",
      },
    ],
  },
  {
    id: "everyday",
    title: "Everyday life",
    entries: [
      {
        app: "events",
        icon: "ticket",
        line: "See what’s on and get tickets",
        picture: "ticket",
        tone: "deep",
      },
      {
        app: "bookings",
        icon: "calendar",
        line: "Book an appointment with a business",
        tone: "sun",
      },
      {
        app: "education",
        icon: "book",
        line: "Free short courses in Maths, Social Studies and IT",
        tone: "sky",
      },
      {
        app: "games",
        icon: "bingo",
        line: "Barrels Bingo, for a room full of people",
        tone: "paper",
      },
      {
        app: "babydoll",
        icon: "lash",
        line: "A lash, brow and skin studio in St. George’s. We made the website.",
        tone: "paper",
      },
    ],
  },
  {
    id: "travel",
    title: "Travel",
    // ADR-0033: the Authority owns the service, Barrels makes the software.
    note: "These services belong to the Grenada Airports Authority. Barrels Grenada makes the software.",
    entries: [
      {
        app: "mbia",
        icon: "plane",
        line: "Flights, travel and services, for passengers",
        picture: "runway",
        tone: "sun",
      },
      {
        app: "mbia",
        icon: "clock",
        line: "The flights page of the airport website",
        name: "Flights",
        path: "/flights",
        tone: "paper",
      },
      {
        app: "mbia",
        icon: "taxi",
        line: "Ground transport to and from the airport",
        name: "Taxis and transport",
        path: "/travel/ground-transportation",
        tone: "paper",
      },
      {
        app: "mbia",
        icon: "parking",
        line: "Where to park at the airport",
        name: "Parking",
        path: "/travel/parking-at-mbia",
        tone: "paper",
      },
      {
        app: "mbia",
        icon: "bag",
        line: "Left something at the airport?",
        name: "Lost and found",
        path: "/travel/lost-and-found",
        tone: "paper",
      },
      // Few travellers need these two, so they are small links under the tiles.
      {
        app: "gaa",
        foot: true,
        icon: "tower",
        line: "The Authority’s own website: airports, projects and notices",
        tone: "paper",
      },
      // Everybody sees this one link: the page never knows who is staff.
      {
        app: "account",
        foot: true,
        icon: "people",
        line: "Sign in to find your staff apps",
        name: "Airport staff",
        path: "/apps",
        tone: "night",
      },
    ],
  },
  {
    id: "business",
    title: "For your business",
    entries: [
      {
        app: "bookings",
        icon: "calendar",
        line: "Set up your business and open your own booking page today",
        name: "Start taking bookings",
        path: "/studio/signup",
        picture: "diary",
        tone: "deep",
      },
      {
        app: "events",
        icon: "ticket",
        line: "List it and sell tickets online",
        name: "Run an event",
        path: "/dash/events",
        tone: "sun",
      },
      {
        href: "/work-with-us/",
        icon: "tools",
        line: "Software built for your business",
        name: "Work with us",
        tone: "night",
      },
      {
        app: "shop-keeper",
        icon: "shop",
        line: "Sales, stock and the credit book for a corner shop",
        tone: "paper",
        weight: 1.1,
      },
      {
        app: "salesbus",
        icon: "van",
        line: "Orders and deliveries for distributor vans",
        tone: "paper",
      },
      {
        app: "janitor",
        icon: "broom",
        line: "Cleaning shifts, area checks and photo proof",
        tone: "paper",
      },
    ],
  },
];

// Live apps the header lists and no band names.
const HEADER_ONLY = {
  account: { icon: "person", tone: "deep" },
  commit: { icon: "commit", tone: "night" },
  docs: { icon: "pages", tone: "sky" },
  printix: { icon: "scan", tone: "sun" },
};

/** An app's round picture for the header's app list, the same as on its tile. */
export function appIcon(id) {
  const entry =
    AREAS.flatMap((area) => area.entries).find(
      ({ app, path }) => app === id && !path
    ) ?? HEADER_ONLY[id];
  if (!entry) throw new Error(`${id} is in the header but has no picture`);
  return iconHtml(entry);
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const ESCAPABLE = /[&<>"]/gu;
const escapeHtml = (text) => String(text).replace(ESCAPABLE, (c) => ESCAPES[c]);

/** Fail the build on a catalogue the home page cannot show honestly. */
export function assertStoreCatalogue({ apps }) {
  const listed = apps.filter((app) => app.id !== SELF_ID);
  if (!listed.some((app) => app.status === "live"))
    throw new Error("The app catalogue has no live apps for the home page");
  if (
    !listed.some(
      (app) => app.id === LEAD_ID && app.status === "live" && app.url
    )
  )
    throw new Error(`The lead app ${LEAD_ID} is missing or has no url`);
  for (const app of apps)
    if (app.url && !app.url.startsWith("https://"))
      throw new Error(`${app.id} url is not https: ${app.url}`);
}

// Each entry with its catalogue app, or null when there is nothing to show.
const place = (entry, apps) => {
  if (entry.href) return { ...entry, status: "live" };
  const app = apps.find(({ id }) => id === entry.app);
  if (!app) return null;
  const name = entry.name ?? app.name;
  if (app.status === "soon")
    return entry.path ? null : { ...entry, name, id: app.id, status: "soon" };
  // A live app with no known address gets no tile rather than a guessed link.
  if (app.status !== "live" || !app.url) return null;
  return {
    ...entry,
    name,
    href: `${app.url}${entry.path ?? ""}`,
    id: entry.path ? undefined : app.id,
    status: "live",
  };
};
const placed = (area, apps) =>
  area.entries.map((entry) => place(entry, apps)).filter(Boolean);

/** The coming-soon apps the home page names, as catalogue entries. */
export const homeSoonApps = ({ apps }) =>
  AREAS.flatMap((area) => placed(area, apps))
    .filter(({ status }) => status === "soon")
    .map(({ id }) => apps.find((app) => app.id === id));

// What search reads: the words to match, and what a result shows.
const searchData = ({ name, line, tone, id }) =>
  `${id ? ` data-app-id="${escapeHtml(id)}"` : ""} data-line="${escapeHtml(line)}" data-name="${escapeHtml(name)}" data-search="${escapeHtml(`${name} ${line}`.toLowerCase())}" data-tone="${tone}"`;

// The weather tile is filled by forecast.mjs with what GMS publishes. The
// attribution is in the page itself, so it shows with scripts off (ADR-0072).
const forecastText = (line) =>
  `<strong data-forecast-line>${escapeHtml(line)}</strong>
<span>Forecast by the Grenada Meteorological Service</span>
<span data-forecast-alerts-status>See the Alert hub for current warnings.</span>`;

const tile = (entry) => {
  const { href, icon, line, name, picture, tone } = entry;
  const isForecast = entry.id === LEAD_ID;
  // The picture tile stands beside the list of the others, or above it.
  const element = picture ? "div" : "li";
  const kind = picture ? " is-lead" : "";
  const text = isForecast
    ? forecastText(line)
    : `<span>${escapeHtml(line)}</span>`;
  const high = isForecast
    ? '<span class="degrees" data-forecast-high hidden></span>'
    : "";
  return `<${element} class="tile-item${kind}"${searchData(entry)}>
<a class="tile ${tone}"${isForecast ? " data-forecast" : ""} href="${escapeHtml(href)}">${picture ? PICTURES[picture] : ""}${ICONS[icon]}${high}<b>${escapeHtml(name)}</b>
${text}</a>
${isForecast ? '<button class="forecast-retry" data-forecast-retry hidden type="button">Try again</button>' : ""}
</${element}>`;
};

export const iconHtml = ({ icon, tone }) => {
  if (!ICONS[icon]) throw new Error(`No icon named ${icon}`);
  return `<span aria-hidden="true" class="icon ${tone}">${ICONS[icon]}</span>`;
};
// The pictures behind the page name, at home in home.css by their order. Each
// is one of the app pictures; the pills are the bars of the mark.
const BACKDROP = [
  ["weather", "sky"],
  ["ticket", "coral"],
  ["calendar", "sun"],
  ["plane", "deep"],
  ["bingo", "coral"],
  ["shop", "sky"],
  ["taxi", "sun"],
  ["book", "deep"],
];
const PILLS = ["deep", "sun", "coral", "sky"];
// The ones that pass behind the page name, and behind the search field.
const TITLE_BACKDROP = [
  ["scan", "sun"],
  ["clock", "sky"],
  ["ballot", "coral"],
];
const SEARCH_BACKDROP = [
  ["bag", "coral"],
  ["people", "deep"],
  ["van", "sun"],
];
const floaters = (pictures) =>
  pictures
    .map(
      ([icon, tone]) =>
        `<span class="floater">${iconHtml({ icon, tone })}</span>`
    )
    .join("");
export const renderTitleBackdrop = () =>
  `<div aria-hidden="true" class="title-backdrop">${floaters(TITLE_BACKDROP)}</div>`;
export const renderSearchBackdrop = () =>
  `<div aria-hidden="true" class="search-backdrop">${floaters(SEARCH_BACKDROP)}</div>`;
export const renderBackdrop = () =>
  `<div aria-hidden="true" class="backdrop">${floaters(BACKDROP)}${PILLS.map((tone) => `<span class="floater"><span class="pill ${tone}"></span></span>`).join("")}</div>`;
const peek = (entries) =>
  `<span aria-hidden="true" class="peek">${entries
    .slice(0, 3)
    .map(iconHtml)
    .join("")}</span>`;

// A small link under the tiles. Search finds it like a tile.
const footLink = (entry) =>
  `<li${searchData(entry)}><a href="${escapeHtml(entry.href)}">${ICONS[entry.icon]}${escapeHtml(entry.name)}</a></li>`;

// A band is a native details, so it opens with scripts off. The shared name
// keeps one open at a time.
const band = (area, apps, index) => {
  const tiles = placed(area, apps).filter(({ status }) => status === "live");
  const lead = tiles.filter(({ picture }) => picture);
  const others = tiles.filter(({ foot, picture }) => !(foot || picture));
  const names = [...lead, ...others]
    .map(({ name }) => escapeHtml(name))
    .join(", ");
  const links = tiles.filter(({ foot }) => foot).map(footLink);
  const foot = area.note
    ? `<div class="band-foot"><p>${escapeHtml(area.note)}</p>
<ul>${links.join("")}</ul></div>`
    : "";
  return `<details class="band band-${area.id}" id="${area.id}" name="band"${index === 0 ? " open" : ""}>
<summary><h2>${escapeHtml(area.title)}<small>${names}</small></h2>${peek(others)}<span aria-hidden="true" class="band-sign"></span></summary>
<div class="band-body">
${lead.map(tile).join("")}
<ul class="tiles">${others.map(tile).join("\n")}</ul>
${foot}
</div>
</details>`;
};

// Notify me (#2495). The link opens the inline form (forms.mjs), which posts
// the address in the JSON body only, never in a URL. Its status line is the
// live region for the result. Without a Turnstile site key (notify false) there
// is no form, only the link to the newsletter: the API would refuse every
// attempt, so the entry must not look like it can take one.
const notifyForm = (
  id,
  name
) => `<form class="notify-form" data-notify-form="${id}" hidden id="notify-${id}" novalidate>
<div class="field">
<label for="notify-${id}-email">Email address</label>
<input autocomplete="email" aria-describedby="notify-${id}-note notify-${id}-email-error notify-${id}-status" data-validate id="notify-${id}-email" maxlength="254" name="email" required type="email">
<p class="error" hidden id="notify-${id}-email-error"></p>
</div>
<p class="form-note" id="notify-${id}-note">We send a confirmation link first. Every email we send has an unsubscribe link.</p>
<div class="form-actions">
<button type="submit">Notify me<span class="visually-hidden"> about ${name}</span></button>
<button class="button-link-quiet" data-notify-close type="button">Close<span class="visually-hidden"> notify form for ${name}</span></button>
</div>
<p aria-live="polite" class="form-status" id="notify-${id}-status" role="status" tabindex="-1"></p>
</form>`;
const soonEntry = (entry, notify) => {
  const id = escapeHtml(entry.id);
  const name = escapeHtml(entry.name);
  const link = notify
    ? `<a aria-controls="notify-${id}" aria-expanded="false" class="button-link button-link-quiet" data-notify-open="${id}" href="${NOTIFY_HREF}" id="notify-open-${id}">Notify me<span class="visually-hidden"> about ${name}</span></a>`
    : `<a class="button-link button-link-quiet" href="${NOTIFY_HREF}">Notify me<span class="visually-hidden"> about ${name}</span></a>`;
  return `<li class="soon-card" data-soon-id="${id}" data-weight="${entry.weight ?? 1}" id="soon-${id}"${searchData(entry)}>
${ICONS[entry.icon]}
<h3>${name}</h3><p>${escapeHtml(entry.line)}</p>
${link}${notify ? notifyForm(id, name) : ""}
</li>`;
};

// The list is the content. store.mjs draws the circles that pick from it.
const soonSection = (entries, notify) =>
  entries.length === 0
    ? ""
    : `<section aria-labelledby="soon-title" class="soon" id="coming-soon">
<h2 id="soon-title">Coming soon</h2>
<p>Pick an app and we’ll email you when it opens.</p>
<div class="soon-panel" data-soon>
<div aria-label="Apps coming soon" class="circles" data-soon-circles hidden role="group"></div>
<ul class="soon-list">${entries.map((entry) => soonEntry(entry, notify)).join("\n")}</ul>
</div>
</section>`;

/** The apps of the home page. `notify` is false when the build has no Turnstile site key. */
export function renderStore({ apps }, { notify = true } = {}) {
  const soon = AREAS.flatMap((area) => placed(area, apps)).filter(
    ({ status }) => status === "soon"
  );
  return `<div class="bands">
${AREAS.map((area, index) => band(area, apps, index)).join("\n")}
</div>
${soonSection(soon, notify)}`;
}
