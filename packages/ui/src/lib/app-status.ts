/**
 * The owner's choice of 3 Dec 2026 for the Barrels apps (#2475): "live"
 * (shown) or "soon" (shown as coming soon).
 *
 * An id that is not in this map is not listed: every selector and the
 * launcher treat it the same as "hidden". Apps the owner chose not to list
 * are simply absent, because the repository is public and an id can itself
 * give away a plan. The only "hidden" entries are keys the launcher already
 * has (`./app-launcher`), kept so it is plain why they get no public tile.
 * Never add an id here just to hide it.
 *
 * Ids, statuses and registry keys only: this file ships to the browser with the
 * launcher, so it must not carry names, summaries or addresses (those are in
 * `./app-catalogue`). The registry keys (`APP_AUTH_KEYS`) are the public keys of
 * `apps/api/fastapi/src/auth/apps.py`, nothing more.
 * Details of the apps that may be listed live in `./app-catalogue`.
 */

export type AppStatus = "live" | "soon" | "hidden";

export const APP_STATUS = {
  events: "live",
  printix: "live",
  bookings: "live",
  babydoll: "live",
  automotive: "soon",
  "shop-keeper": "soon",
  salesbus: "soon",
  // ADR-0079 (7 Dec 2026): a Barrels product any cleaning organisation can use.
  janitor: "soon",
  "barrels-shop": "soon",
  homegrown: "soon",
  delivery: "soon",
  "barrels-business": "soon",
  weather: "live",
  "alert-hub": "live",
  "public-guides": "live",
  "model-dashboard": "soon",
  "met-phone-app": "soon",
  "evidence-library": "soon",
  surface: "soon",
  wis2box: "soon",
  mbia: "live",
  "gaa-admin": "hidden",
  hr: "soon",
  jobs: "soon",
  education: "live",
  knowledge: "soon",
  account: "live",
  "daily-home": "soon",
  passport: "soon",
  community: "soon",
  signal: "live",
  games: "live",
  gaa: "live",
  elections: "live",
  streaming: "soon",
  health: "soon",
  "barrels-home": "live",
  commit: "live",
  "barrels-admin": "hidden",
  subscriptions: "soon",
  docs: "live",
} as const satisfies Record<string, AppStatus>;

export type AppId = keyof typeof APP_STATUS;

/** Ids whose status is not "hidden": the only ones that may carry details. */
export type PublicAppId = {
  [Id in AppId]: (typeof APP_STATUS)[Id] extends "hidden" ? never : Id;
}[AppId];

export function isAppId(id: string): id is AppId {
  return Object.hasOwn(APP_STATUS, id);
}

/** The status of an id. `undefined` (not in the map) means not listed. */
export function appStatus(id: string): AppStatus | undefined {
  return isAppId(id) ? APP_STATUS[id] : undefined;
}

/**
 * The registry key (`apps/api/fastapi/src/auth/apps.py`) of each listed app
 * that signs people in (ADR-0072 decision 4). Catalogue ids are never renamed;
 * this map is the one place the id and the registry key are joined. Only listed
 * apps appear: a hidden or unknown id is never mapped here.
 */
export const APP_AUTH_KEYS: Readonly<Partial<Record<PublicAppId, string>>> = {
  events: "events",
  // Catalogue id stays "printix"; the registry key is "ticketing" (ADR-0076).
  printix: "ticketing",
  bookings: "bookings",
  "shop-keeper": "shopkeeper",
  salesbus: "salesbus",
  janitor: "janitor",
  weather: "weather",
  hr: "hr",
  account: "account",
  signal: "signal",
  mbia: "mbia",
  docs: "docs",
};

/** The registry key of a listed app id, or `undefined` if it has none. */
export function authKeyOf(id: string): string | undefined {
  return Object.entries(APP_AUTH_KEYS).find(([appId]) => appId === id)?.[1];
}

/** The listed app id whose registry key is this one, or `undefined`. */
export function appIdForAuthKey(authKey: string): string | undefined {
  return Object.entries(APP_AUTH_KEYS).find(([, key]) => key === authKey)?.[0];
}
