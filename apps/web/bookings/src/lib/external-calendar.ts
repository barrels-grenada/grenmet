// External calendar feeds (#1977) on Settings > People: the plain-language
// status, error and refresh wording, the host shown for an address, and the
// refusal mapping for each action. Pure helpers only, so client components can
// import them and the rules are testable alone. The address itself is a secret:
// nothing here takes or returns the full URL, only the API's masked host.

import type { ExternalCalendarFeedPublic } from "@barrelsgd/api-client";
import { ResponseError } from "@barrelsgd/api-client";
import { formatDateTime } from "@barrelsgd/bookings-web/lib/booking-format";
import type { FormState } from "@barrelsgd/ui/lib/form-state";
import type { StudioFailure } from "@/lib/studio-errors";
import { studioFailure } from "@/lib/studio-errors";

const RE_HTTPS = /^https?:\/\//iu;
const RE_PATTERN = /[/?#]/u;
const RE_HTTPS_2 = /^https:\/\//iu;
const RE_AT_MOST = /at most/iu;

export type ExternalCalendarState = FormState<
  { message: string },
  StudioFailure
>;

export const EXTERNAL_CALENDAR_IDLE: ExternalCalendarState = {
  status: "idle",
};

/** The actions a person can take on a feed; each names its own refusals. */
export type ExternalCalendarAction =
  | "connect"
  | "change"
  | "refresh"
  | "remove";

export type FeedStatus = "off" | "error" | "never_read" | "stale" | "ok";

/** One line of wording per status: a label, and what it means for bookings. */
export const FEED_STATUS_COPY: Record<
  FeedStatus,
  { label: string; detail: string }
> = {
  ok: {
    label: "Up to date",
    detail: "Busy times from this calendar block those times for bookings.",
  },
  stale: {
    label: "Out of date",
    detail:
      "The calendar has not been read for a while. Busy times from the last read still block bookings.",
  },
  error: {
    label: "Could not read",
    detail: "Busy times from this calendar are not being updated.",
  },
  never_read: {
    label: "Not read yet",
    detail:
      "The first read runs within about 15 minutes, or use Refresh now. Until then, this calendar blocks nothing.",
  },
  off: {
    label: "Off",
    detail: "Busy times from this calendar do not block bookings.",
  },
};

/** The API's short codes for `last_error`; anything else gets the generic line. */
const ERROR_MESSAGES: Record<string, string> = {
  unsafe_url:
    "This address is not one we can read. Use the calendar (ICS) link from your booking tool, starting with https://.",
  fetch_failed:
    "We could not reach this calendar. Check that the link opens in a browser, then use Refresh now.",
  not_calendar:
    "The link opened, but it is not a calendar. Copy the calendar (ICS) link again.",
};

const GENERIC_ERROR =
  "The last read failed. Use Refresh now, or connect the link again.";

export const REFRESH_COOLDOWN_MESSAGE =
  "This calendar was read a moment ago. You can refresh it again in about a minute.";

export const RECURRING_SKIPPED_MESSAGE =
  "Some repeating events could not be read in full, so some of their later times may not block slots. Block them with time off.";

/**
 * Events in the last read that could not be used (a date that does not exist,
 * or a missing or reversed end), so their times are not blocked. Says what to
 * do: check them in the calendar app, fix the dates, then refresh. Someone who
 * cannot change calendars has no Refresh button, so they are told to ask.
 */
export function invalidEventsMessage(count: number, canRefresh = true): string {
  const fix = canRefresh
    ? "Check those events in your calendar app and fix any missing or wrong dates or end times, then use Refresh now."
    : "Ask someone who manages this calendar to fix any missing or wrong dates or end times in those events.";
  return count === 1
    ? `1 event in this calendar could not be read, so its time is not blocked. ${fix}`
    : `${count} events in this calendar could not be read, so their times are not blocked. ${fix}`;
}

export const LIMIT_REACHED_MESSAGE =
  "This organisation has reached the most external calendars it can connect.";

/** The status a feed shows. A disabled feed is off whatever its last read was. */
export function feedStatus(feed: ExternalCalendarFeedPublic): FeedStatus {
  if (!feed.enabled) {
    return "off";
  }
  if (feed.last_error) {
    return "error";
  }
  if (!feed.last_success_at) {
    return "never_read";
  }
  return feed.stale ? "stale" : "ok";
}

/** The plain message for a feed's `last_error` code; null when there is none. */
export function feedErrorMessage(
  code: string | null | undefined
): string | null {
  if (!code) {
    return null;
  }
  return ERROR_MESSAGES[code] ?? GENERIC_ERROR;
}

/** The host of a masked address, with any path or query removed defensively. */
export function hostOf(urlMasked: string): string {
  const withoutScheme = urlMasked.replace(RE_HTTPS, "");
  return withoutScheme.split(RE_PATTERN)[0] ?? "";
}

/** When the calendar was last read, on the business clock; null when it never was. */
export function lastReadLabel(
  feed: Pick<ExternalCalendarFeedPublic, "last_success_at">,
  zone: string
): string | null {
  return feed.last_success_at
    ? formatDateTime(feed.last_success_at, zone)
    : null;
}

/**
 * True when the typed address is not https. The hint is only a nudge: the
 * server decides. Only this boolean leaves the input, never the address.
 */
export function needsHttpsHint(typed: string): boolean {
  const value = typed.trim();
  return value.length > 0 && !RE_HTTPS_2.test(value);
}

function codeOf(data: unknown): string | null {
  if (typeof data === "object" && data !== null && "code" in data) {
    const { code } = data as { code: unknown };
    return typeof code === "string" ? code : null;
  }
  return null;
}

function detailOf(data: unknown): string {
  if (typeof data === "object" && data !== null && "detail" in data) {
    const { detail } = data as { detail: unknown };
    return typeof detail === "string" ? detail : "";
  }
  return "";
}

/**
 * The refusal for one feed action. A 401 is handled by the caller (sign-in).
 * The API's detail text is matched only to tell two 409s apart, and never shown.
 */
export function calendarFailure(
  error: unknown,
  action: ExternalCalendarAction
): StudioFailure {
  if (!ResponseError.is(error)) {
    throw error;
  }
  switch (error.status) {
    case 401:
      return studioFailure(error);
    case 403:
      return {
        kind: "forbidden",
        message: "You need admin access to change calendars.",
        nextStep:
          "Ask the business owner to make you an admin, then try again.",
      };
    case 404:
      return {
        kind: "not_found",
        message: "That calendar is no longer connected.",
        nextStep: "Reload the page to see the calendars that are connected.",
      };
    case 409:
      return conflictFailure(error.data, action);
    case 400:
    case 422:
      return action === "connect"
        ? {
            kind: "invalid",
            message: "That address does not look like a calendar link.",
            nextStep:
              "Paste the full calendar (ICS) link from your booking tool, starting with https://.",
          }
        : {
            kind: "invalid",
            message: "That change was not accepted.",
            nextStep: "Check the details and try again.",
          };
    case 429:
      return {
        kind: "unavailable",
        message: "Too many requests in a short time.",
        nextStep: "Wait a minute, then try again.",
      };
    default:
      return {
        kind: "unavailable",
        message: "We could not save that calendar change.",
        nextStep: "Try again in a moment.",
      };
  }
}

function conflictFailure(
  data: unknown,
  action: ExternalCalendarAction
): StudioFailure {
  if (action === "refresh") {
    return {
      kind: "conflict",
      message: REFRESH_COOLDOWN_MESSAGE,
      nextStep: "Wait about a minute, then refresh again.",
    };
  }
  if (
    codeOf(data) === "EXTERNAL_CALENDAR_LIMIT" ||
    RE_AT_MOST.test(detailOf(data))
  ) {
    return {
      kind: "conflict",
      message: LIMIT_REACHED_MESSAGE,
      nextStep: "Remove a calendar you no longer use, then connect another.",
    };
  }
  return {
    kind: "conflict",
    message: "This provider already has a calendar connected.",
    nextStep: "Remove the current calendar first, then connect the new one.",
  };
}
