"use client";

import type { ReactNode } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Outcome } from "../lib/booking-errors";
import {
  addDays,
  formatDay,
  formatTime,
  groupByDay,
  localDay,
  WINDOW_DAYS,
} from "../lib/booking-format";
import type { SlotList } from "../lib/booking-types";

type Loaded =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; list: SlotList };

interface SlotPickerProps {
  /**
   * The day a visitor had chosen (remembered in the page's link): the first
   * window starts there, and that day is shown, when it is not in the past.
   */
  initialDay?: string | null;
  /** Fetches the open slots for the 14 days from `firstDay`. */
  load: (firstDay: string) => Promise<Outcome<SlotList>>;
  /** Called with true while times are loading, false once they have arrived. */
  onBusyChange?: (busy: boolean) => void;
  /** Called with the chosen start (UTC ISO) or null when the choice is cleared. */
  onChange: (startsAt: string | null) => void;
  /** Called with the day the visitor picks (YYYY-MM-DD), or null when it is cleared, so the flow can remember it. */
  onDayChange?: (day: string | null) => void;
  /** Called when the chosen time is gone from a fresh list (taken, or no longer fits). */
  onUnavailable?: () => void;
  /** Bump to reload the same window (after a slot was taken). */
  reloadKey?: number;
  /**
   * Shown in place of the times when the chosen day (or the window, when no day
   * is chosen) has no free time: the waitlist's join form. Meant to pair with
   * `showFullDays`: without it only days with times are listed, so a day with no
   * times is reached only through a link.
   */
  renderNoTimes?: (day: string) => ReactNode;
  /**
   * Offers every day of the window, not only those with a free time: a day with
   * none reads "No times" and can be chosen (the waitlist's join form then shows).
   * The storefront cannot tell a closed day from a fully booked one, so the wording
   * stays neutral. Off: only days with free times are listed, as before.
   */
  showFullDays?: boolean;
  /** The studio's IANA timezone, for the "today" that starts the window. */
  timeZone: string;
  value: string | null;
}

const NETWORK_MESSAGE =
  "We couldn't load times. Check your connection and try again.";
/** How often an open page checks whether the business's day has turned over. */
const ROLLOVER_CHECK_MS = 60_000;

interface DayEntry {
  day: string;
  slots: SlotList["slots"];
}

/** A day the picker may offer: from today on, inside the 14-day window. */
function isOfferable(
  candidate: string,
  today: string | null,
  windowStart: string | null
): boolean {
  if (today === null || windowStart === null) {
    return false;
  }
  const windowEnd = addDays(windowStart, WINDOW_DAYS - 1);
  return (
    candidate >= today && candidate >= windowStart && candidate <= windowEnd
  );
}

/**
 * The days to list as chips: the open ones, or with the waitlist on (and times
 * loaded), every offerable day of the window.
 */
function listChipDays(
  openDays: DayEntry[],
  windowStart: string | null,
  today: string | null,
  showAllDays: boolean
): { day: string; noTimes: boolean }[] {
  if (!(showAllDays && windowStart)) {
    return openDays.map((entry) => ({ day: entry.day, noTimes: false }));
  }
  return Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(windowStart, i))
    .filter((candidate) => isOfferable(candidate, today, windowStart))
    .map((listed) => ({
      day: listed,
      noTimes: !openDays.some((entry) => entry.day === listed),
    }));
}

/**
 * The no-times panel's day: the chosen day when it is offerable and has no time;
 * with nothing open at all, the first listed day, which is the checked chip.
 */
function pickNoTimesDay(
  chosenDay: string | null,
  openDays: DayEntry[],
  offerable: (candidate: string) => boolean,
  firstListed: string | null
): string | null {
  let candidate: string | null = null;
  if (chosenDay && offerable(chosenDay)) {
    candidate = chosenDay;
  } else if (openDays.length === 0) {
    candidate = firstListed;
  }
  if (!candidate || openDays.some((entry) => entry.day === candidate)) {
    return null;
  }
  return candidate;
}

/** What a turn of the business's day clears: the chosen day (and time), only a time, or nothing. */
function rolloverClears(
  chosenDay: string | null,
  pickedTime: string | null,
  now: string,
  timeZone: string
): "day" | "time" | null {
  if (chosenDay && chosenDay < now) {
    return "day";
  }
  // A time picked under the default day (no day chosen) is checked by
  // its own start, so it cannot outlive midnight either.
  if (pickedTime && localDay(new Date(pickedTime), timeZone) < now) {
    return "time";
  }
  return null;
}

/**
 * The results block's height once times have arrived. Held while the next
 * window loads, so the page below does not jump up and back down.
 */
function useHeldHeight(measurable: boolean) {
  const resultsRef = useRef<HTMLDivElement>(null);
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const measurableRef = useRef(measurable);
  measurableRef.current = measurable;
  useLayoutEffect(() => {
    if (measurable && resultsRef.current) {
      setHeldHeight(resultsRef.current.offsetHeight);
    }
  });
  // Chips re-wrap when the viewport changes (rotation): measure again, but
  // only while the block shows real results, never while it is being held.
  useEffect(() => {
    const remeasure = () => {
      if (measurableRef.current && resultsRef.current) {
        setHeldHeight(resultsRef.current.offsetHeight);
      }
    };
    window.addEventListener("resize", remeasure);
    return () => window.removeEventListener("resize", remeasure);
  }, []);
  return { heldHeight, resultsRef };
}

/** Fetches the window whenever a (fresh) request is set; a stale answer is dropped. */
function useWindowLoader(
  request: { start: string } | null,
  loadRef: { current: SlotPickerProps["load"] },
  setLoaded: (next: Loaded) => void
) {
  useEffect(() => {
    if (!request) {
      return;
    }
    let stale = false;
    setLoaded({ state: "loading" });
    loadRef
      .current(request.start)
      .then((outcome) => {
        if (!stale) {
          setLoaded(loadedFrom(outcome));
        }
      })
      .catch(() => {
        if (!stale) {
          setLoaded({ state: "error", message: NETWORK_MESSAGE });
        }
      });
    return () => {
      stale = true;
    };
  }, [request, loadRef, setLoaded]);
}

/** The checked day chip: the chosen day when listed, else the first fallback. */
function pickActiveDay(
  chosenDay: string | null,
  chipDays: { day: string }[],
  firstWithSlots: string | null,
  firstListedFallback: string | null
): string | null {
  if (chosenDay && chipDays.some((entry) => entry.day === chosenDay)) {
    return chosenDay;
  }
  return firstWithSlots ?? firstListedFallback;
}

/** True when a fresh list no longer holds the chosen time (taken, or no longer fits). */
function isTimeGone(loaded: Loaded, value: string | null): boolean {
  return (
    loaded.state === "ready" &&
    Boolean(value) &&
    !loaded.list.slots.some((slot) => slot.starts_at === value)
  );
}

/** Earlier dates stop at today: a window never starts before it. */
function movedWindowStart(
  windowStart: string,
  by: number,
  today: string | null
): string {
  const moved = addDays(windowStart, by * WINDOW_DAYS);
  return today && moved < today ? today : moved;
}

function windowRangeLabel(windowStart: string | null): string {
  if (!windowStart) {
    return "";
  }
  return `${formatDay(windowStart)} to ${formatDay(addDays(windowStart, WINDOW_DAYS - 1))}`;
}

function loadedFrom(outcome: Outcome<SlotList>): Loaded {
  return outcome.ok
    ? { state: "ready", list: outcome.data }
    : { state: "error", message: outcome.message };
}

function SlotsNav({
  canGoBack,
  onMove,
  rangeLabel,
}: {
  canGoBack: boolean;
  onMove: (by: number) => void;
  rangeLabel: string;
}) {
  return (
    <div className="slots-nav">
      <button
        aria-label="Earlier dates"
        className="btn btn-small slots-nav-button"
        disabled={!canGoBack}
        onClick={() => onMove(-1)}
        type="button"
      >
        <span aria-hidden="true" className="slots-nav-arrow">
          ‹
        </span>
        <span aria-hidden="true">
          Earlier<span className="slots-nav-long"> dates</span>
        </span>
      </button>
      {/* Announced when Earlier or Later dates changes the window. */}
      <span aria-live="polite" className="muted">
        {rangeLabel}
      </span>
      <button
        aria-label="Later dates"
        className="btn btn-small slots-nav-button"
        onClick={() => onMove(1)}
        type="button"
      >
        <span aria-hidden="true">
          Later<span className="slots-nav-long"> dates</span>
        </span>
        <span aria-hidden="true" className="slots-nav-arrow">
          ›
        </span>
      </button>
    </div>
  );
}

function SlotsStatus({
  empty,
  loaded,
  onRetry,
}: {
  empty: boolean;
  loaded: Loaded;
  onRetry: () => void;
}) {
  return (
    <>
      <p aria-live="polite" className="muted slots-status" role="status">
        {loaded.state === "loading" && "Loading times…"}
        {empty && "No times are open on these dates. Try later dates."}
      </p>

      {loaded.state === "error" && (
        <div className="notice notice-error" role="alert">
          <p>{loaded.message}</p>
          <button className="btn btn-small" onClick={onRetry} type="button">
            Try again
          </button>
        </div>
      )}
    </>
  );
}

function DayChips({
  activeDay,
  chipDays,
  name,
  onPick,
}: {
  activeDay: string | null;
  chipDays: { day: string; noTimes: boolean }[];
  name: string;
  onPick: (day: string) => void;
}) {
  return (
    <fieldset className="chips">
      <legend>Day</legend>
      {chipDays.map((entry) => (
        <label className="chip" key={entry.day}>
          <input
            checked={entry.day === activeDay}
            name={name}
            onChange={() => onPick(entry.day)}
            type="radio"
            value={entry.day}
          />
          <span>{formatDay(entry.day)}</span>
          {entry.noTimes ? (
            // One text node: the accessible name is the visible text
            // ("<day> No times, join the waitlist"), as WCAG 2.5.3 asks.
            <span className="muted">{" No times, join the waitlist"}</span>
          ) : null}
        </label>
      ))}
    </fieldset>
  );
}

function TimeChips({
  name,
  onPick,
  timeZone,
  times,
  value,
}: {
  name: string;
  onPick: (startsAt: string) => void;
  timeZone: string;
  times: SlotList["slots"];
  value: string | null;
}) {
  return (
    <fieldset className="chips">
      <legend>Time</legend>
      {times.map((slot) => (
        <label className="chip" key={slot.starts_at}>
          <input
            checked={slot.starts_at === value}
            name={name}
            onChange={() => onPick(slot.starts_at)}
            type="radio"
            value={slot.starts_at}
          />
          <span>{formatTime(slot.starts_at, timeZone)}</span>
        </label>
      ))}
    </fieldset>
  );
}

interface RolloverArgs {
  dayRef: { current: string | null };
  onChangeRef: { current: (startsAt: string | null) => void };
  onDayChangeRef: { current: ((day: string | null) => void) | undefined };
  setDay: (day: string | null) => void;
  setRequest: (
    update: (current: { start: string } | null) => { start: string } | null
  ) => void;
  setToday: (today: string) => void;
  timeZone: string;
  todayRef: { current: string | null };
  valueRef: { current: string | null };
}

/**
 * The business's day turns over while the page stays open (#2250): "today"
 * moves on, a window that now starts in the past moves to today (and
 * reloads), and a chosen day now in the past is cleared, with its time. A
 * later window and a later chosen day stay as they are. Background tabs hold
 * timers back, so coming back into view checks at once too.
 */
function useDayRollover({
  dayRef,
  onChangeRef,
  onDayChangeRef,
  setDay,
  setRequest,
  setToday,
  timeZone,
  todayRef,
  valueRef,
}: RolloverArgs) {
  useEffect(() => {
    const check = () => {
      const previous = todayRef.current;
      const now = localDay(new Date(), timeZone);
      if (previous === null || now === previous) {
        return;
      }
      todayRef.current = now;
      setToday(now);
      setRequest((current) =>
        current && current.start < now ? { start: now } : current
      );
      const clears = rolloverClears(
        dayRef.current,
        valueRef.current,
        now,
        timeZone
      );
      if (clears === "day") {
        setDay(null);
        onDayChangeRef.current?.(null);
      }
      if (clears) {
        onChangeRef.current(null);
      }
    };
    const timer = setInterval(check, ROLLOVER_CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [
    dayRef,
    onChangeRef,
    onDayChangeRef,
    setDay,
    setRequest,
    setToday,
    timeZone,
    todayRef,
    valueRef,
  ]);
}

/** Day then time picker over the availability endpoint, 14 days at a time. */
export function SlotPicker({
  initialDay = null,
  load,
  onBusyChange,
  onChange,
  onDayChange,
  onUnavailable,
  renderNoTimes,
  reloadKey = 0,
  showFullDays = false,
  timeZone,
  value,
}: SlotPickerProps) {
  const id = useId();
  const [today, setToday] = useState<string | null>(null);
  // A fresh object per request: setting it again reloads the same window.
  const [request, setRequest] = useState<{ start: string } | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [day, setDay] = useState<string | null>(initialDay);
  const dayRef = useRef(day);
  dayRef.current = day;
  const todayRef = useRef<string | null>(null);
  const onDayChangeRef = useRef(onDayChange);
  onDayChangeRef.current = onDayChange;
  const initialDayRef = useRef(initialDay);
  const loadRef = useRef(load);
  loadRef.current = load;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const valueRef = useRef(value);
  valueRef.current = value;
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  useEffect(() => {
    onBusyRef.current?.(loaded.state === "loading");
  }, [loaded.state]);

  // "Today" is the studio's, and only known in the browser.
  useEffect(() => {
    const now = localDay(new Date(), timeZone);
    const remembered = initialDayRef.current;
    todayRef.current = now;
    setToday(now);
    // A remembered day that is still ahead starts the first window, so its
    // times are in it; otherwise the window starts today.
    setRequest({
      start: remembered && remembered > now ? remembered : now,
    });
  }, [timeZone]);

  useDayRollover({
    dayRef,
    onChangeRef,
    onDayChangeRef,
    setDay,
    setRequest,
    setToday,
    timeZone,
    todayRef,
    valueRef,
  });

  // The parent bumps reloadKey after a slot was taken: refetch this window.
  const lastReload = useRef(reloadKey);
  useEffect(() => {
    if (reloadKey !== lastReload.current) {
      lastReload.current = reloadKey;
      setRequest((current) => (current ? { start: current.start } : current));
    }
  }, [reloadKey]);

  useWindowLoader(request, loadRef, setLoaded);

  const openDays =
    loaded.state === "ready"
      ? groupByDay(loaded.list.slots, loaded.list.timezone)
      : [];
  const windowStart = request?.start ?? null;
  const offerable = (candidate: string): boolean =>
    isOfferable(candidate, today, windowStart);
  const chipDays = listChipDays(
    openDays,
    windowStart,
    today,
    showFullDays && loaded.state === "ready"
  );
  const firstWithSlots = openDays[0]?.day ?? null;
  const firstListed = chipDays[0]?.day ?? null;
  // The checked chip: the chosen day when listed, else the first day with times,
  // else (waitlist on, nothing open) the first listed day.
  const activeDay = pickActiveDay(
    day,
    chipDays,
    firstWithSlots,
    showFullDays ? firstListed : null
  );
  const times = openDays.find((entry) => entry.day === activeDay)?.slots ?? [];
  // The no-times panel: the chosen day when it is offerable and has no time; with
  // nothing open at all, the first listed day, which is the checked chip.
  const noTimesDay =
    renderNoTimes && loaded.state === "ready"
      ? pickNoTimesDay(day, openDays, offerable, firstListed)
      : null;

  // A chosen time that left the window (or was just taken) is cleared.
  useEffect(() => {
    if (isTimeGone(loaded, value)) {
      onUnavailableRef.current?.();
      onChangeRef.current(null);
    }
  }, [loaded, value]);

  // Measured after every committed ready render, before paint. A window with
  // no times is a short message: it keeps the last height of a window that had
  // times, so going back from it does not jump the page down.
  const { heldHeight, resultsRef } = useHeldHeight(
    loaded.state === "ready" && openDays.length > 0
  );

  const canGoBack = Boolean(today && windowStart && windowStart > today);
  const move = (by: number) => {
    if (windowStart) {
      const start = movedWindowStart(windowStart, by, today);
      setDay(null);
      onDayChangeRef.current?.(null);
      onChange(null);
      setRequest({ start });
    }
  };
  const rangeLabel = windowRangeLabel(windowStart);

  return (
    <div aria-busy={loaded.state === "loading"} className="slots">
      <SlotsNav canGoBack={canGoBack} onMove={move} rangeLabel={rangeLabel} />

      <div
        className="slots-results"
        data-loading={loaded.state === "loading" ? "true" : undefined}
        ref={resultsRef}
        style={
          loaded.state !== "ready" && heldHeight !== null
            ? { minHeight: heldHeight }
            : undefined
        }
      >
        <SlotsStatus
          empty={loaded.state === "ready" && openDays.length === 0}
          loaded={loaded}
          onRetry={() =>
            setRequest((current) =>
              current ? { start: current.start } : current
            )
          }
        />

        {chipDays.length > 0 && (
          <>
            <DayChips
              activeDay={activeDay}
              chipDays={chipDays}
              name={`${id}-day`}
              onPick={(picked) => {
                setDay(picked);
                onDayChangeRef.current?.(picked);
                onChange(null);
              }}
            />
            {times.length > 0 && (
              <TimeChips
                name={`${id}-time`}
                onPick={onChange}
                times={times}
                timeZone={
                  loaded.state === "ready" ? loaded.list.timezone : timeZone
                }
                value={value}
              />
            )}
          </>
        )}

        {noTimesDay && renderNoTimes ? renderNoTimes(noTimesDay) : null}
      </div>
    </div>
  );
}
