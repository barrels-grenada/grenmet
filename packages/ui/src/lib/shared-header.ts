// The shared Barrels header (ADR-0087, ecosystem shell family): logo, wordmark,
// app grid, then the avatar or a Sign in link. This file is the one place the
// naming rule and the mark live. It imports nothing, so the static barrels.gd
// build can load it with Node's type stripping, while the React header
// (`components/shared-header`) uses the same functions.

export type SharedHeaderBrand =
  | { readonly kind: "barrels" }
  | { readonly kind: "account" }
  | { readonly appName: string; readonly kind: "app" };

export interface HeaderBrandText {
  /** Shown beside the logo as a small line, or null. */
  readonly caption: string | null;
  /** The accessible name of the home link. */
  readonly label: string;
  /** The word beside the logo (the lockup already spells "Barrels"). */
  readonly name: string | null;
  /** Whether the full "Barrels" lockup is drawn (else the mark only). */
  readonly showLockup: boolean;
}

/**
 * ADR-0087 naming: only barrels.gd and the account say "Barrels" as their own
 * name; an app shows its own name with a small "from Barrels" line.
 */
export function headerBrandText(brand: SharedHeaderBrand): HeaderBrandText {
  switch (brand.kind) {
    case "barrels":
      return { caption: null, label: "Barrels", name: null, showLockup: true };
    case "account":
      return {
        caption: null,
        label: "Barrels account",
        name: "account",
        showLockup: true,
      };
    default:
      return {
        caption: "from Barrels",
        label: `${brand.appName}, from Barrels`,
        name: brand.appName,
        showLockup: false,
      };
  }
}

/** The approved upright cask, in a 48 by 48 box. */
export const BARRELS_CASK_PATHS = [
  {
    d: "M12 0H36C38.46 5.36 40.18 10.17 41.13 15H6.87C7.82 10.17 9.54 5.36 12 0Z",
    fill: "#ff8577",
  },
  {
    d: "M41.62 18C41.87 19.96 42 21.95 42 24C42 26.05 41.87 28.04 41.62 30H6.38C6.13 28.04 6 26.05 6 24C6 21.95 6.13 19.96 6.38 18Z",
    fill: "#ffd02e",
  },
  {
    d: "M36 48H12C9.54 42.64 7.82 37.83 6.87 33H41.13C40.18 37.83 38.46 42.64 36 48Z",
    fill: "#5fd68a",
  },
] as const;

export const SIGN_IN_LABEL = "Sign in";

export interface SharedHeaderAppLink {
  /** The app's picture, already HTML and decorative: the name says it all. */
  readonly iconHtml: string;
  readonly name: string;
  readonly url: string;
}

const ESCAPES: Readonly<Record<string, string>> = {
  '"': "&quot;",
  "&": "&amp;",
  "'": "&#39;",
  "<": "&lt;",
  ">": "&gt;",
};
const ESCAPABLE = /["&'<>]/gu;
const escapeHtml = (text: string) =>
  text.replace(ESCAPABLE, (character) => ESCAPES[character] ?? character);

const GRID_ICON =
  '<svg aria-hidden="true" class="shared-header-grid-icon" focusable="false" viewBox="0 0 24 24"><path d="M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z"/></svg>';

export function renderBarrelsMarkHtml(): string {
  const paths = BARRELS_CASK_PATHS.map(
    ({ d, fill }) => `<path fill="${fill}" d="${d}"/>`
  ).join("");
  return `<svg aria-hidden="true" class="brand-mark" focusable="false" viewBox="0 0 48 48">${paths}</svg>`;
}

export interface SharedHeaderHtmlOptions {
  /** The account app, for the menu once someone is signed in. */
  readonly accountHref: string;
  /** Where the app grid links go (live apps with an address). */
  readonly apps: readonly SharedHeaderAppLink[];
  readonly brand: SharedHeaderBrand;
  readonly homeHref: string;
  /** Extra navigation placed between the brand and the grid, already HTML. */
  readonly navHtml?: string;
  readonly signInHref: string;
}

/**
 * The same header as plain HTML for static sites (barrels.gd). The grid is a
 * native `<details>`, so it opens and closes with no script. It is drawn signed
 * out; the page's script (`shared-header.mjs`) asks the sign-in site who is here
 * (`./header-person`) and puts the picture and menu in place of Sign in.
 */
export function renderSharedHeaderHtml(
  options: SharedHeaderHtmlOptions
): string {
  const text = headerBrandText(options.brand);
  const name = text.name
    ? `<span class="shared-header-name">${escapeHtml(text.name)}</span>`
    : "";
  const word = text.showLockup ? '<span class="wordmark">Barrels</span>' : "";
  const caption = text.caption
    ? ` <span class="shared-header-caption">${escapeHtml(text.caption)}</span>`
    : "";
  const links = options.apps
    .map(
      ({ iconHtml, name: appName, url }) =>
        `<li><a href="${escapeHtml(url)}">${iconHtml}<span>${escapeHtml(appName)}</span></a></li>`
    )
    .join("");
  return `<header class="site-header shared-header">
<a aria-label="${escapeHtml(text.label)}" class="brand shared-header-brand" href="${escapeHtml(options.homeHref)}">${renderBarrelsMarkHtml()}${word}${name}${caption}</a>
${options.navHtml ?? ""}
<div class="shared-header-actions">
<details class="shared-header-grid">
<summary aria-label="Barrels apps" title="Barrels apps">${GRID_ICON}</summary>
<ul class="shared-header-grid-list">${links}</ul>
</details>
<a class="shared-header-signin" data-account="${escapeHtml(options.accountHref)}" href="${escapeHtml(options.signInHref)}">${SIGN_IN_LABEL}</a>
</div>
</header>`;
}
