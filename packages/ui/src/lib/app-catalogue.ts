/**
 * The one catalogue of Barrels apps that may be listed (#2475). The barrels.gd
 * store reads it; the shared app launcher reads only the statuses
 * (`./app-status`), so an app is listed, announced or kept out of sight in one
 * place.
 *
 * Only live and coming-soon apps have an entry. An app that is not listed has
 * none: `DETAILS` is keyed by `PublicAppId`, so giving a hidden or unknown id
 * a name or summary is a type error.
 * Names, summaries and categories are the owner-reviewed list the choices
 * were made on. Plain data only: no icons and no React. An app's audiences say
 * who it is for. An app with the `staff` audience gets no personal or business
 * button in the store (the store does not read audiences yet; ADR-0072 slice 5).
 * Who sees a launcher tile is the launcher's `staff` flag (`./app-launcher`).
 */
import type { AppId, AppStatus, PublicAppId } from "./app-status";
import { APP_STATUS, authKeyOf } from "./app-status";

/** "pwa" is a phone-first installable app; "web" opens as a website. */
export type AppKind = "web" | "pwa";

export const APP_CATEGORIES = [
  { id: "events", label: "Events and tickets" },
  { id: "bookings", label: "Bookings and appointments" },
  { id: "commerce", label: "Shops and commerce" },
  { id: "weather", label: "Weather and warnings (Met Service)" },
  {
    id: "airport",
    label: "Airport, transport and staff (Airports Authority)",
  },
  { id: "people", label: "People and work" },
  { id: "account", label: "Your Barrels account" },
  { id: "news", label: "News and civic" },
  { id: "health", label: "Health" },
  { id: "barrels", label: "Barrels company, services and platform" },
  { id: "clients", label: "Other client work" },
] as const;

export type AppCategoryId = (typeof APP_CATEGORIES)[number]["id"];

/** Who an app is for. A store listing gets one button per audience (ADR-0072). */
export const APP_AUDIENCES = ["personal", "business", "staff"] as const;
export type AppAudience = (typeof APP_AUDIENCES)[number];

/** "open" runs in the browser; "pwa" is installed to the phone's home screen. */
export type AppInstall = "open" | "pwa";

interface AppDetails {
  /** Non-empty, no repeats. Never an empty list (ADR-0072 decision 3). */
  readonly audiences: readonly [AppAudience, ...AppAudience[]];
  readonly category: AppCategoryId;
  /**
   * A companion tool that host apps open for a job (Scan, ADR-0076 amendment,
   * 15 Dec 2026). It keeps its record here but is never advertised: it is
   * left out of every listing (`publicApps`, `liveApps`, `appsInCategory`,
   * the store and the launcher grid) and found only by `appById`.
   */
  readonly companion?: true;
  /** How the app is installed. Must match `kind` where `kind` is set. */
  readonly install: AppInstall;
  /** Set only where the repository knows how the app is delivered. */
  readonly kind?: AppKind;
  readonly name: string;
  /** Barrels publishes every entry (ADR-0072 decision 4). */
  readonly publisher: "barrels";
  /** One line on what the app is. Left out where none has been written. */
  readonly summary?: string;
  /**
   * Production address (`docs/deployment.md`, canonical app domains). Only on
   * live apps whose host is known. The launcher takes addresses from each
   * host's own environment instead, so staging links stay on staging.
   */
  readonly url?: string;
}

/** A live or coming-soon app. There is no such record for a hidden app. */
export interface CatalogueApp extends AppDetails {
  /**
   * The app's key in the API registry (`src/auth/apps.py`), from
   * `APP_AUTH_KEYS` in `./app-status`. Absent for an app that does not sign
   * people in. Catalogue ids are never renamed (ADR-0072 decision 4).
   */
  readonly authKey?: string;
  readonly id: PublicAppId;
  readonly status: Exclude<AppStatus, "hidden">;
}

const DETAILS: Readonly<Record<PublicAppId, AppDetails>> = {
  events: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "events",
    kind: "web",
    name: "Events",
    summary: "Listings, tickets, organiser console",
    url: "https://events.barrels.gd",
  },
  printix: {
    audiences: ["business"],
    install: "pwa",
    publisher: "barrels",
    category: "events",
    kind: "pwa",
    name: "Printix Scanner",
    summary: "Scans tickets at the gate",
    url: "https://scan.barrels.gd",
    companion: true,
  },
  bookings: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "bookings",
    kind: "web",
    name: "Bookings",
    summary: "Appointment booking for businesses and their customers",
    url: "https://bookings.barrels.gd",
  },
  babydoll: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "bookings",
    kind: "web",
    name: "Babydoll Beauty Bar",
    summary: "Studio website",
    url: "https://babydollbeautybar.com",
  },
  automotive: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "bookings",
    name: "Automotive",
    summary: "Garages and car services",
  },
  "shop-keeper": {
    audiences: ["business"],
    install: "pwa",
    publisher: "barrels",
    category: "commerce",
    name: "Shop Keeper",
    summary: "Corner-shop sales, stock and credit book",
  },
  salesbus: {
    audiences: ["business"],
    install: "pwa",
    publisher: "barrels",
    category: "commerce",
    name: "Salesbus",
    summary: "Distributor van orders and deliveries",
  },
  "barrels-shop": {
    audiences: ["business"],
    install: "open",
    publisher: "barrels",
    category: "commerce",
    name: "Barrels Shop",
    summary: "Online shop for merchants",
  },
  homegrown: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "commerce",
    name: "Homegrown",
    summary: "Local produce and makers",
  },
  delivery: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "commerce",
    name: "Delivery",
    summary: "Local delivery",
  },
  "barrels-business": {
    audiences: ["business"],
    install: "open",
    publisher: "barrels",
    category: "commerce",
    name: "Barrels Business",
    summary: "One workspace for a business",
  },
  weather: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    kind: "web",
    name: "Weather",
    summary: "Public forecasts, observations and warnings",
    url: "https://weather.barrels.gd",
  },
  "alert-hub": {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    kind: "web",
    name: "Alert hub",
    summary: "Public warnings, map and history",
    url: "https://cap.barrels.gd",
  },
  "public-guides": {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    name: "Public guides",
    summary: "Preparedness and how-to pages",
  },
  "model-dashboard": {
    audiences: ["staff"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    name: "Model dashboard",
    summary: "Raw model charts for approved organisations",
  },
  "met-phone-app": {
    audiences: ["personal"],
    install: "pwa",
    publisher: "barrels",
    category: "weather",
    name: "Met Service phone app",
    summary: "Installable public weather app",
  },
  "evidence-library": {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    name: "Evidence library",
    summary: "Met Service reports in one place",
  },
  surface: {
    audiences: ["staff"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    name: "Climate database (SURFACE)",
    summary: "Climate data for Met Service staff",
  },
  wis2box: {
    audiences: ["staff"],
    install: "open",
    publisher: "barrels",
    category: "weather",
    name: "Data exchange (wis2box)",
    summary: "Weather data exchange with the world",
  },
  janitor: {
    audiences: ["business"],
    install: "pwa",
    publisher: "barrels",
    category: "people",
    name: "Janitor",
    summary: "Cleaning shifts, area checks and photo proof for cleaning teams",
  },
  hr: {
    audiences: ["staff"],
    install: "open",
    publisher: "barrels",
    category: "people",
    name: "HR",
    summary: "Staff records and leave for any organisation",
  },
  jobs: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "people",
    name: "Barrels Jobs",
    summary: "Jobs board",
  },
  education: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "people",
    name: "Learn",
    summary: "Free short courses in Maths, Social Studies and IT",
    url: "https://learn.barrels.gd",
  },
  knowledge: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "people",
    name: "Barrels Knowledge",
    summary: "Ask-anything search over documents",
  },
  account: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "account",
    kind: "web",
    name: "Account",
    summary: "Profile, photo, security, my bookings and tickets",
    url: "https://account.barrels.gd",
  },
  "daily-home": {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "account",
    name: "Barrels daily home",
    summary: "One front door to a person’s activity",
  },
  passport: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "account",
    name: "Barrels Passport",
    summary: "Stamp cards, points and badges",
  },
  community: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "account",
    name: "Community app",
    summary: "Profiles, following and posts",
  },
  signal: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "news",
    kind: "web",
    name: "Signal",
    summary: "News and daily briefing reader",
    url: "https://signal.barrels.gd",
  },
  games: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "events",
    kind: "web",
    name: "Games",
    summary: "Barrels Bingo, for a room full of people",
    url: "https://games.barrels.gd",
  },
  // The passenger website of Maurice Bishop International Airport.
  mbia: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "airport",
    kind: "web",
    name: "MBIA",
    summary:
      "Maurice Bishop International Airport: flights, travel and services",
    url: "https://mbia.barrels.gd",
  },
  // The Authority's own public website (ADR-0033: its content, our software).
  gaa: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "airport",
    kind: "web",
    name: "Airports Authority",
    summary: "The Authority’s website: airports, projects and notices",
    url: "https://gaa.barrels.gd",
  },
  elections: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "news",
    kind: "web",
    name: "Elections",
    summary: "Election coverage and history",
    url: "https://elections.barrels.gd",
  },
  streaming: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "news",
    name: "Streaming and media",
    summary: "Local streaming with a creator portal",
  },
  health: {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "health",
    name: "Barrels Health",
    summary: "Clinic software with the medical record",
  },
  "barrels-home": {
    audiences: ["personal", "business"],
    install: "open",
    publisher: "barrels",
    category: "barrels",
    kind: "web",
    name: "Barrels Grenada",
    summary: "The company homepage",
    url: "https://barrels.gd",
  },
  commit: {
    audiences: ["personal"],
    install: "open",
    publisher: "barrels",
    category: "barrels",
    kind: "web",
    name: "Commit",
    summary: "Engineering blog, one post per release",
    url: "https://commit.barrels.gd",
  },
  subscriptions: {
    audiences: ["business"],
    install: "open",
    publisher: "barrels",
    category: "barrels",
    name: "App subscriptions",
    summary: "Plan and billing screens inside each app",
  },
  docs: {
    audiences: ["business"],
    install: "open",
    publisher: "barrels",
    category: "barrels",
    kind: "web",
    name: "Docs",
    summary: "Documentation and developer portal",
    url: "https://docs.barrels.gd",
  },
};

function isPublicAppId(id: AppId): id is PublicAppId {
  return APP_STATUS[id] !== "hidden";
}

// In the order of `APP_STATUS`. Companion tools are in this list so `appById`
// finds them, and are filtered out of every listing below.
const ALL_APPS: readonly CatalogueApp[] = (Object.keys(APP_STATUS) as AppId[])
  .filter(isPublicAppId)
  .map((id) => {
    const authKey = authKeyOf(id);
    return {
      ...DETAILS[id],
      id,
      status: APP_STATUS[id],
      ...(authKey === undefined ? {} : { authKey }),
    };
  });

const PUBLIC_APPS: readonly CatalogueApp[] = ALL_APPS.filter(
  (app) => app.companion !== true
);

/** Live and coming-soon apps, in catalogue order. Never a companion tool. */
export function publicApps(): readonly CatalogueApp[] {
  return PUBLIC_APPS;
}

/** Apps people can open today. */
export function liveApps(): readonly CatalogueApp[] {
  return PUBLIC_APPS.filter((app) => app.status === "live");
}

/** Apps announced as coming soon. */
export function comingSoonApps(): readonly CatalogueApp[] {
  return PUBLIC_APPS.filter((app) => app.status === "soon");
}

/** Live and coming-soon apps of one category. */
export function appsInCategory(
  category: AppCategoryId
): readonly CatalogueApp[] {
  return PUBLIC_APPS.filter((app) => app.category === category);
}

/** One live or coming-soon app, companion tools included. A hidden or unknown id gives `undefined`. */
export function appById(id: string): CatalogueApp | undefined {
  return ALL_APPS.find((app) => app.id === id);
}
