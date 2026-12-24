"use client";

import type { PictureItemPublic } from "@barrelsgd/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LogChoice } from "@/components/quick-actions";
import { QuickActions } from "@/components/quick-actions";
import { AviationPanel, PublicPanel } from "@/components/warning-panels";
import type { AirportChoices } from "@/lib/form-choices";
import type { ScreenPicture } from "@/lib/picture";
import {
  formatTime,
  isSevere,
  newestFirst,
  sectionTitle,
  WARNINGS_SECTION,
  warningsSection,
} from "@/lib/picture";
import {
  inDoubt,
  isOlderNews,
  learn,
  PUBLIC_SITE,
} from "@/lib/public-warnings";

/** The aviation warnings must show a new warning within 30 s (#3783): poll at half that. */
export const POLL_MS = 15_000;
/** A poll that hangs must not pass for a live screen: give up on it after this long. */
export const FETCH_TIMEOUT_MS = 10_000;
/** No good answer for this long marks the picture stale, even if no poll has failed (#1887). */
export const STALE_MS = 60_000;
/** A picture the API generated longer ago than this is old, however recently it arrived (a cached answer). */
export const DATA_STALE_MS = 300_000;
const FUTURE_SKEW_MS = 60_000;
const OPSLOG_SECTION = "opslog";
const CLOCK_TICK_MS = 5000;

interface NowViewProps {
  /** The writable logs and incident categories the forms offer. */
  choices?: {
    airports?: AirportChoices | null;
    categories: readonly { id: string; name: string }[];
    logs: readonly LogChoice[];
    places?: readonly string[];
  };
  initialNotice?: { good: boolean; text: string } | null;
  initialPicture: ScreenPicture;
  /** Use the same read time on the server and during hydration. */
  initialReadAt?: number;
  /** The organisation's address segment, used for the polling route. */
  org: string;
  pollMs?: number;
  /** The weather site, where each public warning has its page. */
  publicSite?: string;
  staleMs?: number;
  /** Wall-screen mode (#3785): large type, no forms, no pointer needed. */
  wall?: boolean;
}

/** Type sizes for the two modes: wall text must read at 3 m on a 1080p screen. */
const SIZE = {
  desk: { body: "text-sm", item: "text-sm", title: "font-semibold" },
  wall: {
    body: "text-3xl",
    item: "text-3xl leading-snug",
    title: "text-4xl font-bold",
  },
} as const;

type Size = (typeof SIZE)[keyof typeof SIZE];

/** A signal that aborts after `ms` (older TV browsers lack `AbortSignal.timeout`), and a way to stop its timer. */
export function timeoutSignal(ms: number): {
  clear: () => void;
  signal: AbortSignal;
} {
  if (typeof AbortSignal.timeout === "function") {
    return { clear: () => undefined, signal: AbortSignal.timeout(ms) };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { clear: () => clearTimeout(timer), signal: controller.signal };
}

/** Keeps a wall screen awake where the browser allows it; quietly nothing elsewhere. */
function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!(active && "wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let cancelled = false;
    const acquire = async () => {
      try {
        lock = await navigator.wakeLock.request("screen");
      } catch {
        lock = undefined;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && !cancelled) void acquire();
    };
    // acquire() catches its own failure.
    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => undefined);
    };
  }, [active]);
}

/** Incidents as cards: title, a written severity and the opening time, each linking to the incident. */
export function IncidentList({
  items,
  org,
}: {
  items: readonly PictureItemPublic[];
  org: string;
}) {
  return (
    <ul className="space-y-3">
      {newestFirst(items).map((item) => (
        <li className="rounded-lg border p-3" key={item.id}>
          <div className="flex items-start justify-between gap-2">
            <a
              className="text-sm font-medium hover:underline"
              href={`/${encodeURIComponent(org)}/incidents/${encodeURIComponent(item.id)}`}
            >
              {item.title}
            </a>
            <span
              className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${
                isSevere(item.severity)
                  ? "border-destructive bg-destructive/10"
                  : "border-warning bg-warning/10"
              }`}
            >
              {item.severity}
            </span>
          </div>
          <p className="text-muted-foreground mt-0.5 text-xs">
            Opened {formatTime(item.occurred_at)}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The shift log as a timeline, newest first; each entry links to its page. */
export function ShiftTimeline({
  items,
  org,
}: {
  items: readonly PictureItemPublic[];
  org: string;
}) {
  return (
    <ol className="relative space-y-4 border-l pl-4">
      {newestFirst(items).map((item) => (
        <li className="relative" key={item.id}>
          <span
            aria-hidden="true"
            className="bg-primary absolute top-1.5 -left-[21px] size-2 rounded-full"
          />
          <p className="font-mono text-xs tabular-nums">
            {formatTime(item.occurred_at)}
          </p>
          <a
            className="text-sm hover:underline"
            href={`/${encodeURIComponent(org)}/log/entries/${encodeURIComponent(item.id)}`}
          >
            {item.title}
          </a>
        </li>
      ))}
    </ol>
  );
}

function SectionItems({
  items,
  org,
  sectionKey,
  size,
  wall,
}: {
  items: readonly PictureItemPublic[];
  org: string;
  sectionKey: string;
  size: Size;
  wall: boolean;
}) {
  if (!wall && sectionKey === "incidents")
    return <IncidentList items={items} org={org} />;
  if (!wall && sectionKey === OPSLOG_SECTION)
    return <ShiftTimeline items={items} org={org} />;
  return (
    <ul className={`space-y-1 ${size.item}`}>
      {newestFirst(items).map((item) => (
        <li className="flex gap-3" key={item.id}>
          <span className="text-muted-foreground tabular-nums">
            {formatTime(item.occurred_at)}
          </span>
          <span>{item.title}</span>
        </li>
      ))}
    </ul>
  );
}

function Section({
  countOnly = false,
  enabled,
  items,
  org,
  sectionKey,
  size,
  title,
  wall,
}: {
  org: string;
  sectionKey: string;
  wall: boolean;
  /** Wall mode shows how many entries, never their text: the room reads the wall. */
  countOnly?: boolean;
  enabled: boolean;
  items: readonly PictureItemPublic[];
  size: Size;
  title: string;
}) {
  const open = items.length;
  return (
    <section aria-label={title} className="bg-card rounded-md border p-4">
      <h2
        className={`mb-2 flex items-baseline justify-between gap-2 ${size.title}`}
      >
        {title}
        {!wall && enabled && open > 0 ? (
          <span className="text-muted-foreground text-xs font-normal">
            {sectionKey === "incidents"
              ? `${open} open`
              : `${open} ${open === 1 ? "entry" : "entries"}`}
          </span>
        ) : null}
      </h2>
      {enabled ? null : (
        <p className={`text-muted-foreground ${size.item}`}>Not switched on</p>
      )}
      {enabled && items.length === 0 ? (
        <p className={`text-muted-foreground ${size.item}`}>Nothing open</p>
      ) : null}
      {enabled && countOnly && items.length > 0 ? (
        <p className={size.item}>
          {items.length} {items.length === 1 ? "entry" : "entries"}
        </p>
      ) : null}
      {enabled && !countOnly && open > 0 ? (
        <SectionItems
          items={items}
          org={org}
          sectionKey={sectionKey}
          size={size}
          wall={wall}
        />
      ) : null}
    </section>
  );
}

/** One card for each section of the picture that is not a warning. */
function OtherSections({
  className,
  org,
  picture,
  size,
  wall,
}: {
  className: string;
  org: string;
  picture: ScreenPicture;
  size: Size;
  wall: boolean;
}) {
  return (
    <div className={className}>
      {picture.sections
        .filter((s) => s.key !== WARNINGS_SECTION)
        .map((s) => (
          <Section
            countOnly={wall && s.key === OPSLOG_SECTION}
            enabled={s.enabled}
            items={s.items}
            key={s.key}
            org={org}
            sectionKey={s.key}
            size={size}
            title={sectionTitle(s.key)}
            wall={wall}
          />
        ))}
    </div>
  );
}

/**
 * The timer's read and the one after a saved form can be under way together. Each takes
 * a turn and asks, when it has its answer, whether a later one answered before it: then
 * its news is older than what is on the screen.
 */
function useTurns() {
  const asked = useRef(0);
  const answered = useRef(0);
  return useCallback(() => {
    asked.current += 1;
    const turn = asked.current;
    return () => {
      if (turn < answered.current) return true;
      answered.current = turn;
      return false;
    };
  }, []);
}

/**
 * The Now view: the aviation and the public warnings side by side, then one card per
 * section. It re-reads them on a timer. A failed refresh keeps the last picture and
 * says so, so a stale screen never passes for a live one, and an unread list of
 * warnings never passes for an empty one.
 */
export function NowView({
  choices,
  initialNotice,
  initialPicture,
  initialReadAt,
  org,
  pollMs = POLL_MS,
  publicSite = PUBLIC_SITE,
  staleMs = STALE_MS,
  wall = false,
}: NowViewProps) {
  const size = wall ? SIZE.wall : SIZE.desk;
  const [picture, setPicture] = useState(initialPicture);
  const [publicWarnings, setPublicWarnings] = useState(() =>
    learn(null, initialPicture.public_warnings)
  );
  const [lastGood, setLastGood] = useState(
    () => new Date(initialReadAt ?? Date.now())
  );
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(lastGood.getTime());
  // The browser's own clock at the last good read. The first one came with the
  // page, by the server's clock: comparing the two would call it old at once.
  const [readHere, setReadHere] = useState(now);

  const takeTurn = useTurns();
  // When the picture on the screen was made.
  const madeAt = useRef(initialPicture.generated_at);

  const refresh = useCallback(async () => {
    const overtaken = takeTurn();
    const timeout = timeoutSignal(FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(
        `/api/picture/${encodeURIComponent(org)}${wall ? "?wall=1" : ""}`,
        { cache: "no-store", signal: timeout.signal }
      );
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      if (!response.ok) throw new Error(`status ${response.status}`);
      const next = (await response.json()) as ScreenPicture;
      if (overtaken()) return;
      // The list and the picture are each judged by their own time.
      setPublicWarnings((known) => learn(known, next.public_warnings));
      if (isOlderNews(next.generated_at, madeAt.current)) return;
      madeAt.current = next.generated_at;
      setPicture(next);
      setLastGood(new Date());
      setReadHere(Date.now());
      setFailed(false);
    } catch {
      if (overtaken()) return;
      setFailed(true);
    } finally {
      timeout.clear();
    }
  }, [org, takeTurn, wall]);

  useEffect(() => {
    const timer = setInterval(refresh, pollMs);
    return () => clearInterval(timer);
  }, [refresh, pollMs]);

  // A clock tick, so age is judged even when a poll never returns; also on waking.
  useEffect(() => {
    const opened = Date.now();
    setReadHere(opened);
    setNow(opened);
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const generated = Date.parse(picture.generated_at);
  // Missing, unreadable or future-dated (over 1 minute) generation time is untrustworthy too.
  const dated = Number.isFinite(generated) && generated - now <= FUTURE_SKEW_MS;
  const dataOld = !dated || now - generated > DATA_STALE_MS;
  // Without a time to trust, nothing is said about what was so at some moment.
  const shownAt = dated ? formatTime(new Date(generated).toISOString()) : null;
  const unanswered = failed || now - readHere > staleMs;
  const stale = unanswered || dataOld;

  useWakeLock(wall);

  // Escape leaves the wall screen: no pointer needed at the screen.
  useEffect(() => {
    if (!wall) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape")
        window.location.assign(`/${encodeURIComponent(org)}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wall, org]);

  // On the wall the public warnings have the right half to themselves, and the other
  // sections stand below the aviation warnings: so everything fits without scrolling.
  const panels = `grid items-start gap-4 ${wall ? "lg:grid-cols-2 lg:grid-rows-[auto_1fr]" : "md:grid-cols-2"}`;
  const href = wall
    ? `/${encodeURIComponent(org)}`
    : `/${encodeURIComponent(org)}?wall=1`;

  return (
    <div className={wall ? "space-y-6" : "space-y-4"}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className={`text-muted-foreground ${size.body}`}>
          Updated {formatTime(lastGood.toISOString())}
        </p>
        {wall ? null : (
          <>
            <a
              className={`hover:bg-muted ml-auto rounded-md border px-2.5 py-1 ${size.body}`}
              href={`/${encodeURIComponent(org)}/incidents`}
            >
              Incidents
            </a>
            <a
              className={`hover:bg-muted rounded-md border px-2.5 py-1 ${size.body}`}
              href={`/${encodeURIComponent(org)}/log`}
            >
              Ops log
            </a>
          </>
        )}
        <a
          className={`hover:bg-muted ${wall ? "ml-auto" : ""} rounded-md border px-2.5 py-1 ${size.body}`}
          href={href}
        >
          {wall ? "Exit wall screen (Esc)" : "Wall screen"}
        </a>
      </div>
      {stale ? (
        <p
          className={`border-warning rounded-md border px-4 py-2 ${size.body}`}
          role="alert"
        >
          Could not refresh, showing the picture from{" "}
          {shownAt ?? "an unknown time"}
        </p>
      ) : null}
      <div className={panels}>
        <AviationPanel
          knownAt={shownAt}
          section={warningsSection(picture)}
          size={size}
          stale={stale}
        />
        <div className={wall ? "lg:row-span-2" : undefined}>
          <PublicPanel
            known={publicWarnings}
            site={publicSite}
            size={size}
            stale={inDoubt(publicWarnings, unanswered, now)}
            wall={wall}
          />
        </div>
        <OtherSections
          className={
            wall
              ? "space-y-4"
              : "grid items-start gap-4 md:col-span-2 md:grid-cols-2"
          }
          org={org}
          picture={picture}
          size={size}
          wall={wall}
        />
      </div>
      {choices && !wall ? (
        <QuickActions
          airports={choices.airports}
          categories={choices.categories}
          initialNotice={initialNotice}
          logs={choices.logs}
          onDone={refresh}
          org={org}
          places={choices.places}
        />
      ) : null}
    </div>
  );
}
