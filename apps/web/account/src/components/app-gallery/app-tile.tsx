import type { LauncherAppMeta } from "@barrelsgd/ui/lib/app-launcher";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { ReactNode } from "react";
import { AppSheet } from "@/components/app-gallery/app-sheet";
import {
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { PageAccountField } from "@/components/page-account";
import { StatusBadge } from "@/components/settings-rows";
import type {
  GalleryAccountApp,
  GalleryState,
  GalleryTile,
} from "@/lib/app-gallery";
import {
  describeAccess,
  galleryState,
  joinedLine,
  STATE_WORDS,
} from "@/lib/app-gallery";

/** The Apps page copy, shared with its loading frame so nothing moves. */
export const APPS_DESCRIPTION =
  "Open an app, join a new one, or leave one you no longer need. Each app keeps its own sign-in.";

/** 3 across below 360 px, 4 from there, 6 from `md` (the page is `max-w-3xl`). */
export const SHELF_GRID =
  "grid grid-cols-3 gap-1 min-[360px]:grid-cols-4 md:grid-cols-6";

export type ShelfKind = "yours" | "more";

/**
 * Under More apps, on the page and its loading frame: the barrels.gd store
 * lists every Barrels app, including ones this page does not offer (owner,
 * 7 Dec 2026).
 */
export const STORE_LINK = {
  href: "https://barrels.gd",
  label: "See every Barrels app at barrels.gd",
} as const;

/**
 * Every tile of a shelf, and its placeholder while loading, is this tall.
 * "Your apps" (132 px): 4 px, the 48 px logo, 4 px, two 16 px name lines and
 * the 44 px options button. "More apps" (108 px): the same with a 16 px caption
 * line and 4 px in place of the button.
 */
export const TILE_HEIGHTS = {
  yours: "h-33",
  more: "h-27",
} as const satisfies Record<ShelfKind, string>;

const FOCUS =
  "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none";

/** The logo and name as one target. It never shares space with the options. */
const TILE = cn(
  "hover:bg-muted flex w-full min-w-0 flex-col items-center gap-1 rounded-xl px-1 pt-1",
  FOCUS
);

/**
 * Under the name, centred: its own 44 px, clear of the logo and the name. The
 * dots sit at the top of that box so they read as part of the tile.
 */
const OPTIONS_BUTTON = cn(
  "text-muted-foreground hover:bg-muted hover:text-foreground flex size-11 shrink-0 items-start justify-center rounded-xl pt-1",
  FOCUS
);

export const CLOSE_CLASS = cn(
  "text-foreground hover:bg-muted flex min-h-11 w-full items-center justify-center rounded-lg text-sm font-medium",
  FOCUS
);

/** Where a tile's details are shown without script, on the same page. */
export function appDetailsHref(key: string): string {
  return `/apps?app=${encodeURIComponent(key)}#app-details`;
}

// The short word under a tile whose tap does not lead to a Join button, so the
// state is readable before the sheet opens. The full sentence is in the sheet.
const TILE_CAPTIONS: Readonly<Partial<Record<GalleryState, string>>> = {
  pending: "Waiting",
  "admin-only": "Admin only",
};

const BADGE_TONES = {
  joined: "on",
  pending: "neutral",
  "admin-only": "off",
  "not-joined": "off",
} as const satisfies Record<GalleryState, "on" | "off" | "neutral">;

/**
 * The app's logo: the launcher's colour and icon, the same drawing as the
 * header launcher and the store. An app the launcher has no tile for gets a
 * neutral square with its first letter.
 */
export function AppIcon({
  meta,
  name,
}: {
  readonly meta?: LauncherAppMeta;
  readonly name: string;
}) {
  const Icon = meta?.icon;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl text-lg font-semibold",
        meta?.colour ?? "border-border bg-muted text-foreground border"
      )}
    >
      {Icon ? <Icon className="size-6" /> : name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function TileFace({
  caption,
  spoken,
  tile,
}: {
  readonly caption?: string;
  /** Read after the name by screen readers: the state and what a tap does. */
  readonly spoken: string;
  readonly tile: GalleryTile;
}) {
  return (
    <>
      <AppIcon meta={tile.meta} name={tile.name} />
      <span className="text-foreground line-clamp-2 max-h-8 w-full text-center text-xs leading-4 font-medium break-words">
        {tile.name}
        <span className="sr-only">, {spoken}</span>
      </span>
      {caption ? (
        <span
          aria-hidden="true"
          className="text-muted-foreground -mt-1 h-4 w-full truncate text-center text-xs leading-4"
        >
          {caption}
        </span>
      ) : null}
    </>
  );
}

function MoreDots() {
  return (
    <svg
      aria-hidden="true"
      className="size-5"
      fill="currentColor"
      viewBox="0 0 20 20"
    >
      <circle cx="4" cy="10" r="1.75" />
      <circle cx="10" cy="10" r="1.75" />
      <circle cx="16" cy="10" r="1.75" />
    </svg>
  );
}

interface AppActions {
  readonly join: (formData: FormData) => Promise<never>;
  readonly leave: (formData: FormData) => Promise<never>;
}

function AppKeyForm({
  action,
  appKey,
  children,
}: {
  readonly action: (formData: FormData) => Promise<never>;
  readonly appKey: string;
  readonly children: ReactNode;
}) {
  return (
    <form action={action}>
      <PageAccountField />
      <input name="app" type="hidden" value={appKey} />
      {children}
    </form>
  );
}

/**
 * The details of one app: the logo, name and state, the catalogue's line on
 * the app, what joining or leaving means, the joined date, then the actions.
 * Shown in the tile's sheet, and in the page itself for `/apps?app=<key>`.
 */
export function AppDetails({
  actions,
  app,
  close,
  tile,
}: {
  readonly actions: AppActions;
  readonly app: GalleryAccountApp;
  /** How the details are put away: the dialog's own form, or a link. */
  readonly close: ReactNode;
  readonly tile: GalleryTile;
}) {
  const state = galleryState(app);
  const joined = joinedLine(app);
  const canLeave = app.joined && app.can_leave;
  const canJoin = !(app.joined || app.pending) && app.can_join;
  return (
    <div className="flex flex-col gap-4 p-5">
      <div className="flex items-center gap-3">
        <AppIcon meta={tile.meta} name={tile.name} />
        <div className="min-w-0 space-y-1">
          <h2 className="text-foreground truncate text-lg font-semibold">
            {tile.name}
          </h2>
          <StatusBadge tone={BADGE_TONES[state]}>
            {STATE_WORDS[state]}
          </StatusBadge>
        </div>
      </div>
      <div className="space-y-2 text-sm">
        {tile.summary ? (
          <p className="text-foreground">{tile.summary}</p>
        ) : null}
        <p className="text-muted-foreground">{describeAccess(app)}</p>
        {joined ? <p className="text-muted-foreground">{joined}</p> : null}
      </div>
      {/* The actions of one app, most used first. "Remove and erase" (#2544)
          takes the last place here, under Leave. */}
      <div className="flex flex-col gap-2">
        {app.joined && tile.href ? (
          <a
            aria-label={`Open ${tile.name}`}
            className={primaryButtonClass}
            href={tile.href}
          >
            Open
          </a>
        ) : null}
        {canJoin ? (
          <AppKeyForm action={actions.join} appKey={app.key}>
            <button
              aria-label={`Join ${tile.name}`}
              className={primaryButtonClass}
              type="submit"
            >
              Join
            </button>
          </AppKeyForm>
        ) : null}
        {canLeave ? (
          <AppKeyForm action={actions.leave} appKey={app.key}>
            <button
              aria-label={`Leave ${tile.name}`}
              className={secondaryButtonClass}
              type="submit"
            >
              Leave
            </button>
          </AppKeyForm>
        ) : null}
      </div>
      {close}
    </div>
  );
}

/** Closes the dialog it sits in, with no script of its own. */
function CloseSheet() {
  return (
    <form method="dialog">
      <button className={CLOSE_CLASS} type="submit">
        Close
      </button>
    </form>
  );
}

/**
 * One app in a shelf. A joined app whose address is known is a link that opens
 * it (the whole logo and name), with a three-dot link under the name for its
 * sheet; any other tile is one link that opens the sheet. Join, Leave and the
 * wording live in the sheet.
 */
export function AppTile({
  actions,
  app,
  shelf,
  tile,
}: {
  readonly actions: AppActions;
  readonly app: GalleryAccountApp;
  readonly shelf: ShelfKind;
  readonly tile: GalleryTile;
}) {
  const state = galleryState(app);
  const words = STATE_WORDS[state].toLowerCase();
  const height = TILE_HEIGHTS[shelf];
  const details = appDetailsHref(app.key);
  const sheet = (
    <AppDetails
      actions={actions}
      app={app}
      close={<CloseSheet />}
      tile={tile}
    />
  );
  if (app.joined && tile.href) {
    return (
      <li className={cn(height, "flex min-w-0 flex-col items-center")}>
        <a className={TILE} href={tile.href}>
          <TileFace spoken={`${words}, opens the app`} tile={tile} />
        </a>
        <AppSheet
          href={details}
          label={tile.name}
          trigger={<MoreDots />}
          triggerClassName={OPTIONS_BUTTON}
          triggerLabel={`${tile.name}: details and options`}
        >
          {sheet}
        </AppSheet>
      </li>
    );
  }
  return (
    <li className={cn(height, "min-w-0")}>
      <AppSheet
        href={details}
        label={tile.name}
        trigger={
          <TileFace
            caption={TILE_CAPTIONS[state]}
            spoken={`${words}, shows details`}
            tile={tile}
          />
        }
        triggerClassName={cn(TILE, "h-full")}
      >
        {sheet}
      </AppSheet>
    </li>
  );
}
