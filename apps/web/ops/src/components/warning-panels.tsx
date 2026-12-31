import type {
  PictureItemPublic,
  PictureSection,
  PublicWarning,
  PublicWarningLater,
} from "@barrelsgd/api-client";
import {
  severityLevel,
  WARNING_LEVEL_SURFACE,
  WARNING_LEVEL_SWATCH,
  warningLevelHeading,
} from "@barrelsgd/gms/warning-levels";
import type { ReactNode } from "react";
import { useId } from "react";
import {
  formatDayTime,
  formatTime,
  isSevere,
  newestFirst,
} from "@/lib/picture";
import type { PublicWarningsKnown } from "@/lib/public-warnings";
import { mostSevere } from "@/lib/public-warnings";

/** Type sizes of a panel: the desk, or the wall that is read at 3 m. */
export interface PanelSize {
  body: string;
  title: string;
}

/**
 * Nobody can scroll the wall: it names the most severe and says how many more there
 * are. A long name gets one line and long areas two, one while the list cannot be
 * read and its notice takes room: so three fit on 1080p.
 */
export const WALL_LIMIT = 3;

/** The list of warnings on the public site, or the page of one of them. */
function publicPage(site: string, one = ""): string {
  return new URL(`/alerts${one}`, site).href;
}

const NOT_NONE = "This does not mean that there are none.";
const EVERYWHERE = "Grenada, Carriacou and Petite Martinique";

function Panel({
  children,
  size,
  source,
  title,
}: {
  children: ReactNode;
  size: PanelSize;
  /** What the panel covers, so that an empty one never speaks for the other. */
  source: string;
  title: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 className={size.title} id={id}>
        {title}
      </h2>
      <p className={`text-muted-foreground ${size.body}`}>{source}</p>
      <div aria-live="polite" className="space-y-2">
        {children}
      </div>
    </section>
  );
}

function Nothing({ children, size }: { children: string; size: PanelSize }) {
  return (
    <p
      className={`text-muted-foreground rounded-md border px-4 py-3 ${size.body}`}
    >
      {children}
    </p>
  );
}

/** For a list that could not be read: it never looks like an empty one. */
function NotKnown({
  children,
  size,
}: {
  children: ReactNode;
  size: PanelSize;
}) {
  return (
    <p
      className={`border-warning bg-warning/10 rounded-md border px-4 py-3 ${size.body}`}
    >
      {children}
    </p>
  );
}

function AviationWarnings({
  items,
  size,
}: {
  items: readonly PictureItemPublic[];
  size: PanelSize;
}) {
  return (
    <ul aria-label="Active aviation warnings" className="space-y-2">
      {newestFirst(items).map((item) => (
        <li
          className={`rounded-md border-l-8 px-4 py-3 ${
            isSevere(item.severity)
              ? "border-destructive bg-destructive/10"
              : "border-warning bg-warning/10"
          }`}
          key={item.id}
        >
          <p className={size.title}>{item.title}</p>
          <p className={size.body}>
            {item.severity}, issued {formatTime(item.occurred_at)}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Aerodrome and wind shear warnings, from the operations picture. */
export function AviationPanel({
  knownAt,
  section,
  size,
  stale,
}: {
  /** When the picture on the screen was true; null when that is not known. */
  knownAt: string | null;
  section: PictureSection | null;
  size: PanelSize;
  stale: boolean;
}) {
  const items = section?.items ?? [];
  let content: ReactNode;
  if (section && !section.enabled) {
    content = (
      <Nothing size={size}>
        Aviation warnings are not switched on for this organisation.
      </Nothing>
    );
  } else if (items.length > 0) {
    content = <AviationWarnings items={items} size={size} />;
  } else if (stale || !section) {
    content = (
      <NotKnown size={size}>
        Aviation warnings cannot be read right now.{" "}
        {section && knownAt
          ? `None was active at ${knownAt}. There may be one now.`
          : NOT_NONE}
      </NotKnown>
    );
  } else {
    content = <Nothing size={size}>No active aviation warnings</Nothing>;
  }
  return (
    <Panel
      size={size}
      source="For the airport: aerodrome and wind shear"
      title="Aviation warnings"
    >
      {content}
    </Panel>
  );
}

/** One public warning in the order of the public site: level, what, where, when. */
function PublicWarningItem({
  current,
  site,
  size,
  wall,
  warning,
}: {
  current: boolean;
  site: string;
  size: PanelSize;
  wall: boolean;
  warning: PublicWarning | PublicWarningLater;
}) {
  const level = severityLevel(warning.severity);
  const until = warning.expires
    ? formatDayTime(warning.expires)
    : "further notice";
  const when =
    "starts" in warning
      ? `Starts ${formatDayTime(warning.starts)}, until ${until}`
      : `Until ${until}`;
  const text = "flex min-w-0";
  // On the wall a long text ends in "…"; the public page has all of it.
  const cut = (lines: string) => (wall ? `${lines} break-words` : "");
  // The wall sets two facts on a line, so that every warning it names fits the screen.
  const row = wall
    ? `${text} flex-wrap items-center gap-x-4`
    : `${text} flex-col gap-1`;
  return (
    <li className="bg-card grid grid-cols-[8px_minmax(0,1fr)] overflow-hidden rounded-md border">
      <span aria-hidden="true" className={WARNING_LEVEL_SWATCH[level]} />
      <div className={`px-4 ${wall ? "py-2" : "space-y-1 py-3"}`}>
        <div className={row}>
          <p
            className={`w-fit rounded px-2 font-bold ${size.body} ${WARNING_LEVEL_SURFACE[level]}`}
          >
            {warningLevelHeading(level)}
          </p>
          <p className={`${size.title} ${cut("line-clamp-1")}`}>
            {wall ? (
              warning.event
            ) : (
              <a
                className="underline underline-offset-4 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
                href={publicPage(
                  site,
                  `/${encodeURIComponent(warning.identifier)}`
                )}
                rel="noopener noreferrer"
                target="_blank"
              >
                {warning.event}
                <span className="sr-only"> (opens the public page)</span>
              </a>
            )}
          </p>
        </div>
        <div className={row}>
          <p
            className={`${size.body} ${cut(current ? "line-clamp-2" : "line-clamp-1")}`}
          >
            {warning.areas.length > 0 ? warning.areas.join(", ") : EVERYWHERE}
          </p>
          <p className={`font-medium ${size.body}`}>{when}</p>
        </div>
      </div>
    </li>
  );
}

function PublicWarningList({
  current,
  label,
  site,
  size,
  wall,
  warnings,
}: {
  current: boolean;
  label: string;
  site: string;
  size: PanelSize;
  wall: boolean;
  warnings: readonly (PublicWarning | PublicWarningLater)[];
}) {
  if (warnings.length === 0) return null;
  return (
    <>
      <h3 className={`font-semibold ${size.body}`}>{label}</h3>
      <ul aria-label={label} className="space-y-2">
        {warnings.map((warning) => (
          <PublicWarningItem
            current={current}
            key={`${warning.identifier} ${"starts" in warning ? warning.starts : ""}`}
            site={site}
            size={size}
            wall={wall}
            warning={warning}
          />
        ))}
      </ul>
    </>
  );
}

/** What did not fit on the wall, in one short line: every line takes room. */
function moreWords(
  { more, moreInEffect }: { more: number; moreInEffect: number },
  host: string
): string {
  const words = `${more} more on ${host}`;
  return moreInEffect > 0
    ? `${words}, ${moreInEffect} of them in effect`
    : words;
}

/** Why the list may not be true now, and what was known last. */
function publicNotKnown({ last }: PublicWarningsKnown): string {
  const words = "Public warnings cannot be read right now.";
  if (!last) return `${words} ${NOT_NONE}`;
  const at = formatDayTime(last.asOf);
  return last.inEffect.length + last.later.length > 0
    ? `${words} These were known at ${at}. There may be newer ones.`
    : `${words} None was known at ${at}. There may be one now.`;
}

/**
 * The weather warnings of GMS for the public: flood, wind, sea, tropical cyclone. The
 * words and colours are those of the public site. Practice is one plain line, never a
 * warning. The wall has no links and a limit.
 */
export function PublicPanel({
  known,
  site,
  size,
  stale,
  wall,
}: {
  known: PublicWarningsKnown;
  site: string;
  size: PanelSize;
  stale: boolean;
  wall: boolean;
}) {
  const { host } = new URL(site);
  const { last } = known;
  const current = known.current && !stale;
  const inEffect = last?.inEffect ?? [];
  const later = last?.later ?? [];
  const shown = mostSevere(
    { inEffect, later },
    wall ? WALL_LIMIT : Number.POSITIVE_INFINITY
  );
  const list = { current, site, size, wall };
  return (
    <Panel
      size={size}
      source="For everyone in Grenada, from GMS"
      title="Public weather warnings"
    >
      {current ? null : (
        <NotKnown size={size}>
          {publicNotKnown(known)} Look at{" "}
          {wall ? (
            host
          ) : (
            <a
              className="underline"
              href={publicPage(site)}
              rel="noopener noreferrer"
              target="_blank"
            >
              {host}
            </a>
          )}{" "}
          or ask the forecaster.
        </NotKnown>
      )}
      {current && inEffect.length === 0 ? (
        <Nothing size={size}>
          {later.length > 0
            ? "No public weather warning is in effect yet"
            : "No public weather warnings in effect"}
        </Nothing>
      ) : null}
      {/* Above the list: a long one must never push this off the wall. */}
      {shown.more > 0 ? (
        <p className={`font-semibold ${size.body}`}>{moreWords(shown, host)}</p>
      ) : null}
      <PublicWarningList
        label={current ? "In effect" : "In effect when last read"}
        warnings={shown.inEffect}
        {...list}
      />
      <PublicWarningList
        label={current ? "Starts later" : "To start later when last read"}
        warnings={shown.later}
        {...list}
      />
      {current && last && last.practice > 0 ? (
        <p className={`text-muted-foreground ${size.body}`}>
          Practice only, not a real warning: {last.practice}{" "}
          {last.practice === 1 ? "exercise or test" : "exercises or tests"}
        </p>
      ) : null}
    </Panel>
  );
}
