import type { LucideIcon } from "lucide-react";
import {
  BookOpen,
  Briefcase,
  CalendarCheck,
  CloudSun,
  LayoutDashboard,
  Newspaper,
  Plane,
  Radio,
  ScanLine,
  ShieldCheck,
  Siren,
  Ticket,
  User,
  UsersRound,
} from "lucide-react";
import { appIdForAuthKey, appStatus } from "./app-status";

/**
 * The one map of Barrels apps for the shared launcher, keyed by catalogue id
 * (ADR-0072 decision 4). The account apps API names apps by registry key;
 * `launcherKeyForAuthKey` maps that to the id. Colours are existing theme
 * tokens, so both themes work without new variables.
 *
 * Three staff tools (`gmsdash`, `cms`, `cap`) have no catalogue entry, so the
 * store does not list them and their key is their registry key.
 */
export interface LauncherAppMeta {
  /** Tailwind classes for the tile: a semantic background and its foreground. */
  readonly colour: string;
  readonly icon: LucideIcon;
  readonly label: string;
  /** A staff tool is shown only to people who joined it, never advertised. */
  readonly staff: boolean;
}

// The `staff` flags are hard-coded for now; #2322 replaces them with the
// scope the API reports for each app.
export const LAUNCHER_APPS = {
  account: {
    colour: "bg-primary text-primary-foreground",
    icon: User,
    label: "Account",
    staff: false,
  },
  bookings: {
    colour: "bg-info text-info-foreground",
    icon: CalendarCheck,
    label: "Bookings",
    staff: false,
  },
  events: {
    colour: "bg-warning text-warning-foreground",
    icon: Ticket,
    label: "Events",
    staff: false,
  },
  printix: {
    colour: "bg-success text-success-foreground",
    icon: ScanLine,
    // Scan is a companion tool, never advertised: only people who joined it
    // see a tile (ADR-0076 amendment, 15 Dec 2026).
    label: "Scan",
    staff: true,
  },
  weather: {
    colour: "bg-info-soft text-info-soft-foreground",
    icon: CloudSun,
    label: "Weather",
    staff: false,
  },
  mbia: {
    colour: "bg-primary-soft text-primary-soft-foreground",
    icon: Plane,
    label: "Airport",
    staff: false,
  },
  signal: {
    colour: "bg-secondary text-secondary-foreground",
    icon: Radio,
    label: "Signal",
    staff: false,
  },
  docs: {
    colour: "bg-accent text-accent-foreground",
    icon: BookOpen,
    label: "Docs",
    staff: false,
  },
  "barrels-admin": {
    colour: "bg-destructive text-destructive-foreground",
    icon: ShieldCheck,
    label: "Admin",
    staff: true,
  },
  "gaa-admin": {
    colour: "bg-primary text-primary-foreground",
    icon: Briefcase,
    label: "GMS Admin",
    staff: true,
  },
  gmsdash: {
    colour: "bg-info text-info-foreground",
    icon: LayoutDashboard,
    label: "GMS Pro",
    staff: true,
  },
  cms: {
    colour: "bg-warning-soft text-warning-soft-foreground",
    icon: Newspaper,
    label: "Content",
    staff: true,
  },
  cap: {
    colour: "bg-warning text-warning-foreground",
    icon: Siren,
    label: "CAP",
    staff: true,
  },
  hr: {
    colour: "bg-success text-success-foreground",
    icon: UsersRound,
    label: "HR",
    staff: true,
  },
} as const satisfies Record<string, LauncherAppMeta>;

export type LauncherAppKey = keyof typeof LAUNCHER_APPS;

export function isLauncherAppKey(key: string): key is LauncherAppKey {
  return Object.hasOwn(LAUNCHER_APPS, key);
}

/** One tile as a host passes it to the launcher: plain data, no icons. */
export interface LauncherTile {
  readonly href: string;
  readonly key: LauncherAppKey;
}

export interface LauncherGroup {
  readonly id: string;
  readonly label: string;
  readonly tiles: readonly LauncherTile[];
}

/**
 * An entry of the account apps API (`GET /auth/account/apps`), the fields used.
 * `key` is the registry key (`src/auth/apps.py`), not the catalogue id.
 */
export interface LauncherAccountApp {
  readonly joined: boolean;
  readonly key: string;
}

/**
 * The launcher key of a registry key: the catalogue id of the listed app that
 * carries it through `authKey`, or the registry key itself for a staff tool the
 * catalogue does not list. `undefined` when the launcher has no tile for it.
 */
export function launcherKeyForAuthKey(
  authKey: string
): LauncherAppKey | undefined {
  const id = appIdForAuthKey(authKey) ?? authKey;
  return isLauncherAppKey(id) ? id : undefined;
}

/** Address of each app, from the host's own env. An app with none is not shown. */
export type LauncherUrls = Partial<Readonly<Record<string, string>>>;

/** The colour, icon and label of an app the launcher knows, by its id. */
export function launcherAppMeta(id: string): LauncherAppMeta | undefined {
  return isLauncherAppKey(id) ? LAUNCHER_APPS[id] : undefined;
}

/**
 * Whether the app catalogue lets the launcher advertise a public app: only
 * apps the owner chose to show. A hidden, coming-soon or unknown app gets no
 * tile.
 * Staff tiles do not pass through here: they follow membership alone.
 */
export function isListedInLauncher(key: LauncherAppKey): boolean {
  return appStatus(key) === "live";
}

/** Shown when there is no session or the API call failed. */
export const FALLBACK_APP_KEYS = [
  "account",
  "bookings",
  "events",
] as const satisfies readonly LauncherAppKey[];

function tilesFor(
  keys: Iterable<string>,
  urls: LauncherUrls
): readonly LauncherTile[] {
  const tiles: LauncherTile[] = [];
  for (const key of keys) {
    const href = urls[key];
    if (!(href && isLauncherAppKey(key))) {
      continue;
    }
    if (LAUNCHER_APPS[key].staff || isListedInLauncher(key)) {
      tiles.push({ href, key });
    }
  }
  return tiles;
}

/** Public list used when the person's apps cannot be read. */
export function fallbackLauncherGroups(
  urls: LauncherUrls
): readonly LauncherGroup[] {
  return [
    {
      id: "barrels-apps",
      label: "Barrels apps",
      tiles: tilesFor(FALLBACK_APP_KEYS, urls),
    },
  ];
}

/**
 * Group the apps for the panel. "Your apps": Account first, then every app the
 * person joined. "More from Barrels": public self-service apps not joined.
 * A public app gets a tile only when the app catalogue lists it as live
 * (`./app-status`). Staff apps appear only when joined (the API gives staff
 * access to people who may use them), so a customer never sees them; the
 * catalogue status does not change that either way. `null` (no session, or the
 * call failed) gives the static public list.
 */
export function buildLauncherGroups(
  apps: readonly LauncherAccountApp[] | null,
  urls: LauncherUrls
): readonly LauncherGroup[] {
  if (apps === null) {
    return fallbackLauncherGroups(urls);
  }
  const joined = new Set(
    apps
      .filter((app) => app.joined)
      .map((app) => launcherKeyForAuthKey(app.key))
      .filter((key) => key !== undefined)
  );
  const yours = ["account"];
  const more: string[] = [];
  for (const key of Object.keys(LAUNCHER_APPS)) {
    if (key === "account" || !isLauncherAppKey(key)) {
      continue;
    }
    if (joined.has(key)) {
      yours.push(key);
    } else if (!LAUNCHER_APPS[key].staff) {
      more.push(key);
    }
  }
  const groups: LauncherGroup[] = [
    { id: "your-apps", label: "Your apps", tiles: tilesFor(yours, urls) },
    {
      id: "more-apps",
      label: "More from Barrels",
      tiles: tilesFor(more, urls),
    },
  ];
  return groups.filter((group) => group.tiles.length > 0);
}
