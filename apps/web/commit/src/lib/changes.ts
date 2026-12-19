// The "All changes" index: every structured entry (`<New>`, `<Improved>`,
// `<Fixed>`, `<Breaking>` sections of `<Entry>` and `<Notice>` lines) of the
// published posts, flattened for month-by-month listing, client-side
// filtering and per-app pages and feeds. Pure helpers over post front matter
// and raw MDX, so tests can feed them fixtures.

import type { AppSlug, Availability } from "@/lib/apps";
import { APPS } from "@/lib/apps";
import { PULL_REFERENCE } from "@/lib/pull-links";

export const CHANGE_TYPES = ["new", "improved", "fixed", "breaking"] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export const CHANGE_TYPE_LABELS: Record<ChangeType, string> = {
  new: "New",
  improved: "Improved",
  fixed: "Fixed",
  breaking: "Breaking",
};

export interface ChangeEntry {
  app?: AppSlug;
  date: string;
  /** Stable within a build: `<post slug>-<position in the post>`. */
  id: string;
  prs: string[];
  release?: string;
  slug: string;
  status?: Availability;
  text: string;
  type: ChangeType;
}

export interface ChangePost {
  content: string;
  date: string;
  release?: string;
  slug: string;
}

const SECTION_TYPES: Record<string, ChangeType> = {
  New: "new",
  Improved: "improved",
  Fixed: "fixed",
  Breaking: "breaking",
};

const SECTION = /<(New|Improved|Fixed|Breaking)>([\s\S]*?)<\/\1>/gu;
const ENTRY = /<(Entry|Notice)((?:"[^"]*"|[^>"])*)>([\s\S]*?)<\/\1>/gu;
const ATTRIBUTE = /([a-zA-Z]+)="([^"]*)"/gu;
const LINK = /\[([^\]]*)\]\([^)]*\)/gu;
/** Inline code spans: their text is kept exactly as written. */
const CODE_SPAN = /(`+)([\s\S]*?)\1/u;
const STRONG = /(\*\*|__)(\S(?:[\s\S]*?\S)?)\1/gu;
const EMPHASIS_STAR = /\*(\S(?:[\s\S]*?\S)?)\*/gu;
const EMPHASIS_UNDERSCORE =
  /(?<![\p{L}\p{N}_])_(\S(?:[\s\S]*?\S)?)_(?![\p{L}\p{N}_])/gu;
const SPACES = /\s+/gu;
/**
 * Source the release page never shows: MDX and HTML comments and fenced code.
 * Removed before entries are read so the archive and feeds show no more than the page.
 */
const HIDDEN = [
  /\{\s*\/\*[\s\S]*?\*\/\s*\}/gu,
  /<!--[\s\S]*?-->/gu,
  // A fence may be indented up to three spaces and closed by a longer fence.
  /^ {0,3}((`|~)\2{2,})[^\n]*\n[\s\S]*?^ {0,3}\1\2*[ \t]*$/gmu,
];

function attributes(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of source.matchAll(ATTRIBUTE)) {
    out[match[1] as string] = match[2] as string;
  }
  return out;
}

function withoutEmphasis(source: string): string {
  return source
    .replace(STRONG, "$2")
    .replace(EMPHASIS_STAR, "$1")
    .replace(EMPHASIS_UNDERSCORE, "$1");
}

/**
 * Plain text of an entry line: Markdown links, emphasis and code ticks removed,
 * while literal characters (such as `user_name`) are kept.
 */
function plain(source: string): string {
  let rest = source.replace(LINK, "$1");
  let out = "";
  for (let code = CODE_SPAN.exec(rest); code; code = CODE_SPAN.exec(rest)) {
    out += withoutEmphasis(rest.slice(0, code.index)) + (code[2] as string);
    rest = rest.slice(code.index + code[0].length);
  }
  return (out + withoutEmphasis(rest)).replace(SPACES, " ").trim();
}

function withoutHidden(content: string): string {
  return HIDDEN.reduce((text, pattern) => text.replace(pattern, ""), content);
}

function isApp(value: string | undefined): value is AppSlug {
  return value !== undefined && (APPS as readonly string[]).includes(value);
}

function isStatus(value: string | undefined): value is Availability {
  return value === "live" || value === "preview" || value === "coming-soon";
}

/** Entries of one post, in the order they are written. */
export function extractEntries(post: ChangePost): ChangeEntry[] {
  const entries: ChangeEntry[] = [];
  for (const section of withoutHidden(post.content).matchAll(SECTION)) {
    const type = SECTION_TYPES[section[1] as string] as ChangeType;
    for (const entry of (section[2] as string).matchAll(ENTRY)) {
      const attrs = attributes(entry[2] as string);
      const body = plain(entry[3] as string);
      const action = attrs.action ? plain(attrs.action) : "";
      const text = action ? `${body} What you need to do: ${action}` : body;
      if (text === "") {
        continue;
      }
      entries.push({
        id: `${post.slug}-${entries.length + 1}`,
        slug: post.slug,
        date: post.date,
        release: post.release,
        type,
        app: isApp(attrs.app) ? attrs.app : undefined,
        status: isStatus(attrs.status) ? attrs.status : undefined,
        text,
        prs: [
          ...new Set(
            [...text.matchAll(PULL_REFERENCE)].map((m) => m[2] as string)
          ),
        ],
      });
    }
  }
  return entries;
}

/** Every entry of the published posts (newest first), newest post first. */
export function buildChangeIndex(posts: readonly ChangePost[]): ChangeEntry[] {
  return posts.flatMap((post) => extractEntries(post));
}

export interface ChangeFilters {
  /** An app slug, or "general" for entries that name no app. */
  app: string;
  q: string;
  type: "" | ChangeType;
}

export const NO_FILTERS: ChangeFilters = { app: "", type: "", q: "" };
export const GENERAL_APP = "general";

export function hasFilters(filters: ChangeFilters): boolean {
  return filters.app !== "" || filters.type !== "" || filters.q.trim() !== "";
}

function matchesApp(entry: ChangeEntry, app: string): boolean {
  if (app === "") {
    return true;
  }
  return app === GENERAL_APP ? entry.app === undefined : entry.app === app;
}

/** Entries matching every set filter; the text search is case-insensitive and matches every word. */
export function filterEntries(
  entries: readonly ChangeEntry[],
  filters: ChangeFilters
): ChangeEntry[] {
  const words = filters.q.toLowerCase().split(SPACES).filter(Boolean);
  return entries.filter((entry) => {
    if (!matchesApp(entry, filters.app)) {
      return false;
    }
    if (filters.type && entry.type !== filters.type) {
      return false;
    }
    if (words.length === 0) {
      return true;
    }
    const haystack = `${entry.text} ${entry.release ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** Reads `?app=&type=&q=`; unknown apps and types are ignored. */
export function parseFilters(search: string): ChangeFilters {
  const params = new URLSearchParams(search);
  const app = params.get("app") ?? "";
  const type = params.get("type") ?? "";
  return {
    app: app === GENERAL_APP || isApp(app) ? app : "",
    type: (CHANGE_TYPES as readonly string[]).includes(type)
      ? (type as ChangeType)
      : "",
    q: params.get("q")?.slice(0, 200) ?? "",
  };
}

/** The query string (with its leading `?`, or empty) for the set filters. */
export function serializeFilters(filters: ChangeFilters): string {
  const params = new URLSearchParams();
  if (filters.app) {
    params.set("app", filters.app);
  }
  if (filters.type) {
    params.set("type", filters.type);
  }
  if (filters.q.trim()) {
    params.set("q", filters.q.trim());
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** Apps that have at least one entry, in the fixed app order. */
export function appsWithEntries(entries: readonly ChangeEntry[]): AppSlug[] {
  const used = new Set(entries.map((entry) => entry.app));
  return APPS.filter((app) => used.has(app));
}

export function changesPath(): string {
  return "/changes";
}

export function appPath(app: AppSlug): string {
  return `/apps/${app}`;
}

/** Clears the filters, then moves focus to the search box (the Clear button unmounts). */
export function clearFilters(
  update: (filters: ChangeFilters) => void,
  doc: { getElementById: (id: string) => { focus: () => void } | null }
): void {
  update(NO_FILTERS);
  doc.getElementById(SEARCH_ID)?.focus();
}

export const SEARCH_ID = "change-search";
