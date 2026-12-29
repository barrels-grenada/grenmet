import { appById } from "@barrelsgd/ui/lib/app-catalogue";
import type {
  LauncherAppMeta,
  LauncherUrls,
} from "@barrelsgd/ui/lib/app-launcher";
import { launcherAppMeta } from "@barrelsgd/ui/lib/app-launcher";
import { appIdForAuthKey } from "@barrelsgd/ui/lib/app-status";
import { sameEnvironment } from "@barrelsgd/ui/lib/staging-address";
import { barrelsContactHref } from "@barrelsgd/ui/lib/support";
import { env } from "@/env";
import { formatDate } from "@/lib/format-date";

/** The barrels.gd store, or its test copy when this app is on staging. */
export const storeHref = () =>
  sameEnvironment("https://barrels.gd", env.ACCOUNT_APP_URL);

/** The Barrels contact page, or its test copy when this app is on staging. */
export const helpHref = () => barrelsContactHref(env.ACCOUNT_APP_URL);

/** An entry of the account apps API, the fields the Apps page reads. */
export interface GalleryAccountApp {
  readonly can_join: boolean;
  readonly can_leave: boolean;
  readonly connected_at?: string | null;
  readonly joined: boolean;
  readonly key: string;
  readonly label: string;
  readonly pending: boolean;
  readonly source?: string | null;
}

/** What the shared catalogue and launcher know about one app. */
export interface GalleryTile {
  /** Where the app lives, when this host or the catalogue knows it. */
  readonly href?: string;
  /** The launcher's colour and icon. Absent for an app it has no tile for. */
  readonly meta?: LauncherAppMeta;
  readonly name: string;
  /** The catalogue's one line on what the app is. */
  readonly summary?: string;
}

/**
 * The tile of an app the API lists. The registry key is mapped to the
 * catalogue id in one place (`appIdForAuthKey`). The name and summary are the
 * catalogue's; the colour and icon are the launcher's, so the tile matches the
 * header launcher and the store. An app neither knows keeps the API's label and
 * gets a neutral tile: nothing is made up for it here.
 *
 * The address is the host's own (`urls`) first, so staging stays on staging,
 * then the catalogue's address, on staging when this app is.
 */
export function galleryTile(
  app: GalleryAccountApp,
  urls: LauncherUrls
): GalleryTile {
  const id = appIdForAuthKey(app.key) ?? app.key;
  const listed = appById(id);
  const own = Object.hasOwn(urls, id) ? urls[id] : undefined;
  const meta = launcherAppMeta(id);
  // A companion tool (Scan) shows the launcher's short name, not the longer
  // catalogue name that matches its installed app.
  const name = listed?.companion ? meta?.label : listed?.name;
  return {
    href:
      own ?? (listed?.url && sameEnvironment(listed.url, env.ACCOUNT_APP_URL)),
    meta,
    name: name ?? app.label,
    summary: listed?.summary,
  };
}

export type GalleryState = "joined" | "pending" | "admin-only" | "not-joined";

export function galleryState(app: GalleryAccountApp): GalleryState {
  if (app.joined) {
    return "joined";
  }
  if (app.pending) {
    return "pending";
  }
  return app.can_join ? "not-joined" : "admin-only";
}

/** The state in words, for the sheet's badge and the tile's accessible name. */
export const STATE_WORDS: Readonly<Record<GalleryState, string>> = {
  joined: "Joined",
  pending: "Waiting for approval",
  "admin-only": "Given by an administrator",
  "not-joined": "Not joined",
};

/** What joining or leaving means for this app, as the page has always said it. */
export function describeAccess(app: GalleryAccountApp): string {
  // The leave note belongs to an app the person has joined and may leave.
  if (app.joined && app.can_leave) {
    return "Leaving ends your sessions in this app. You can join again any time.";
  }
  if (!app.can_join || app.joined) {
    return "Access is given by an administrator.";
  }
  return app.pending
    ? "Your request is waiting for an administrator to approve it."
    : "Join to ask for access. An administrator approves it.";
}

// How a connection was made, in plain words. "backfill" (an old connection
// recorded later) has no wording.
const SOURCE_WORDS: Readonly<Record<string, string>> = {
  sign_in: "when you signed in",
  store: "from the store",
  invite: "by invitation",
  account: "from your account",
};

/** "Joined 1 December 2026 from the store", or null with no date. */
export function joinedLine(app: GalleryAccountApp): string | null {
  if (!app.connected_at) {
    return null;
  }
  const date = formatDate(app.connected_at, "America/Grenada");
  const words =
    app.source && Object.hasOwn(SOURCE_WORDS, app.source)
      ? SOURCE_WORDS[app.source]
      : undefined;
  return words ? `Joined ${date} ${words}` : `Joined ${date}`;
}
