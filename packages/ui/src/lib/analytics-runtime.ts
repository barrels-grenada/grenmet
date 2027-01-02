import type { CaptureResult, PostHog } from "posthog-js";
import type {
  AnalyticsConfig,
  AnalyticsEvent,
  EventProperties,
} from "./analytics-policy";
import { pageSection, SCHEMA_VERSION, sanitizeEvent } from "./analytics-policy";
import { writeBrowserCookie } from "./browser-cookie";
import { analyticsAllowed } from "./consent-store";
import {
  captureGoogleEvent,
  startGoogleAnalytics,
  stopGoogleAnalytics,
} from "./google-analytics";

let config: AnalyticsConfig | null = null;
let client: PostHog | null = null;
let initializing: Promise<void> | null = null;
let generation = 0;
let lastPage: string | null = null;
let lastSection: string | null = null;
let identifiedId: string | null = null;
/**
 * `consented`: the person accepts analytics. `counting`: they do not, so PostHog
 * only counts page views without cookies or an id (ADR-0075 decision 1).
 */
let mode: "consented" | "counting" | null = null;
/** The page already sent as `$pageview`, so a changed choice never counts it twice. */
let countedPage: string | null = null;

/** The Barrels user ID is a UUID. Anything else (an email, a name) is refused. */
const USER_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** True while this visitor may only be counted, whatever they chose. */
let countOnly = false;

/**
 * For a signed-in account we cannot show to be 13 or over (ADR-0085): no
 * identifier, no Google Analytics and no named actions, only the page count.
 */
export function setCountOnly(value: boolean): void {
  countOnly = value;
}

function allowed() {
  return !countOnly && analyticsAllowed();
}

function enabled() {
  return config !== null && allowed();
}

/** The provider adds many automatic fields. Rebuild the payload from reviewed fields. */
export function filterAnalyticsEvent(
  event: CaptureResult | null
): CaptureResult | null {
  if (!(event && config)) return null;
  const properties = event.properties;
  if (properties.$cookieless_mode === true)
    return cookielessEvent(event, config);
  if (!enabled()) return null;
  if (event.event === "$identify") return identifyEvent(event, config);
  if (event.event === "$pageview" || event.event === "$pageleave")
    return webEvent(event, config);
  const safe = sanitizeEvent(
    config.app,
    event.event,
    properties.reviewed ?? {}
  );
  if (!safe) return null;
  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties: {
      ...safe,
      app: config.app,
      environment: config.environment,
      release: config.release,
      schema_version: SCHEMA_VERSION,
      token: properties.token,
      distinct_id: properties.distinct_id,
      // Only an identified person has a profile; anonymous events carry none.
      $process_person_profile:
        identifiedId !== null && properties.distinct_id === identifiedId,
      $geoip_disable: true,
    },
  };
}

/**
 * PostHog's Web analytics screen counts only its own `$pageview` and
 * `$pageleave` events. The page is named the way GA4 names it (ADR-0075): the
 * app's origin plus the reviewed section, never the real path, query string,
 * fragment or referrer.
 */
function webEvent(
  event: CaptureResult,
  current: AnalyticsConfig
): CaptureResult | null {
  const properties = event.properties;
  // The SDK raises `$pageleave` itself, with no section of its own.
  const safe = sanitizeEvent(
    current.app,
    "page_viewed",
    properties.reviewed ?? { section: lastSection }
  );
  if (!safe) return null;
  const path = safe.section === "home" ? "/" : `/${safe.section}`;
  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties: {
      app: current.app,
      environment: current.environment,
      release: current.release,
      schema_version: SCHEMA_VERSION,
      token: properties.token,
      distinct_id: properties.distinct_id,
      // Random ids the SDK makes; they group page views into a visit.
      $session_id: properties.$session_id,
      $window_id: properties.$window_id,
      $current_url: `${current.origin}${path}`,
      $host: new URL(current.origin).host,
      $pathname: path,
      $process_person_profile:
        identifiedId !== null && properties.distinct_id === identifiedId,
      $geoip_disable: true,
    },
  };
}

/**
 * A visit from a person who has not accepted: page views only. PostHog builds a
 * one-day hash on its server from the IP address, the browser type and the host,
 * then discards the first two; nothing is kept in the browser and the SDK's id
 * is the same fixed word for everybody.
 */
function cookielessEvent(
  event: CaptureResult,
  current: AnalyticsConfig
): CaptureResult | null {
  const isWeb = event.event === "$pageview" || event.event === "$pageleave";
  if (!(isWeb || event.event === "page_viewed")) return null;
  const properties = event.properties;
  const safe = sanitizeEvent(
    current.app,
    "page_viewed",
    properties.reviewed ?? { section: lastSection }
  );
  if (!safe) return null;
  const path = safe.section === "home" ? "/" : `/${safe.section}`;
  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties: {
      ...(isWeb
        ? { $current_url: `${current.origin}${path}`, $pathname: path }
        : safe),
      app: current.app,
      environment: current.environment,
      release: current.release,
      schema_version: SCHEMA_VERSION,
      token: properties.token,
      distinct_id: properties.distinct_id,
      $cookieless_mode: true,
      // PostHog drops a cookieless event without these two.
      $host: new URL(current.origin).host,
      $raw_user_agent: properties.$raw_user_agent,
      // Chooses which day's salt applies.
      $timezone: properties.$timezone,
      $process_person_profile: false,
      $geoip_disable: true,
    },
  };
}

/** The one provider event that is not a reviewed business event: it links the anonymous ID to the Barrels user ID. */
function identifyEvent(
  event: CaptureResult,
  current: AnalyticsConfig
): CaptureResult | null {
  const properties = event.properties;
  if (!identifiedId || properties.distinct_id !== identifiedId) return null;
  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties: {
      app: current.app,
      environment: current.environment,
      release: current.release,
      schema_version: SCHEMA_VERSION,
      token: properties.token,
      distinct_id: identifiedId,
      $anon_distinct_id: properties.$anon_distinct_id,
      $process_person_profile: true,
      $geoip_disable: true,
    },
  };
}

/**
 * A new anonymous id. The SDK's `reset()` also forgets the opt-in, and then it
 * sends nothing until the next start, so the state of this page is said again.
 */
function forgetStoredIdentity(posthog: PostHog): void {
  posthog.reset();
  if (mode === "consented")
    posthog.opt_in_capturing({ captureEventName: false });
  else posthog.opt_out_capturing();
}

/**
 * Links this browser to the opaque Barrels user ID (ADR-0075 decision 6).
 * Only an accepted choice identifies, and only a UUID is sent: never an email,
 * name or phone number. Never calls Sentry.
 */
export function identifyUser(userId: string): void {
  if (!(enabled() && client && USER_ID.test(userId))) return;
  const id = userId.toLowerCase();
  if (identifiedId === id) return;
  try {
    // After a reload the SDK can still hold another person's identity.
    if (
      identifiedId ||
      (client.get_property("$user_state") === "identified" &&
        client.get_distinct_id() !== id)
    )
      forgetStoredIdentity(client);
    identifiedId = id;
    client.identify(id);
  } catch {
    identifiedId = null;
  }
}

/** Forgets the identity at sign-out: a new anonymous ID, no person profile. */
export function resetIdentity(): void {
  identifiedId = null;
  try {
    if (client?.get_property("$user_state") === "identified")
      forgetStoredIdentity(client);
  } catch {
    /* Best effort SDK cleanup. */
  }
}
export function captureEvent<E extends AnalyticsEvent>(
  event: E,
  properties: EventProperties<E>
): void {
  send(event, properties, true);
}

/** `toPostHog` is false when PostHog already has this page; Google has not. */
function send<E extends AnalyticsEvent>(
  event: E,
  properties: EventProperties<E>,
  toPostHog: boolean
): void {
  const counted = mode === "counting" && event === "page_viewed";
  if (!(config && (counted || enabled()))) return;
  const safe = sanitizeEvent(config.app, event, properties);
  if (!safe) return;
  try {
    if (!counted) captureGoogleEvent(config, event, safe);
    if (toPostHog) client?.capture(event, { reviewed: safe });
  } catch {
    /* Analytics cannot affect navigation or business operations. */
  }
}
/** Reads only explicit, reviewed instrumentation attributes, never DOM text or form values. */
export function captureMarkedLink(link: HTMLAnchorElement): void {
  const event = link.dataset.analyticsEvent;
  if (!event) return;
  const properties: Record<string, string> = {};
  if (event === "forecast_tab_selected")
    properties.day = link.dataset.analyticsDay ?? "next";
  if (event === "navigation_category_selected")
    properties.section = pageSection(link.pathname);
  if (event === "external_destination_clicked")
    properties.destination = "other";
  captureEvent(event as AnalyticsEvent, properties);
}

export function capturePage(pathname: string, section: string) {
  if (!(mode === "counting" || enabled()) || lastPage === pathname) return;
  lastPage = pathname;
  if (config?.app === "docs" || config?.app === "signal")
    captureEvent("content_opened", { section: pageSection(pathname) });
  if (config?.app === "gms")
    captureEvent("weather_section_opened", {
      section: pageSection(
        pathname
      ) as EventProperties<"weather_section_opened">["section"],
    });
  if (config?.app === "elections" && pathname === "/forecast")
    captureEvent("forecast_viewed", {});
  // A changed choice on the same page must not count it a second time.
  const counted = countedPage === pathname;
  send(
    "page_viewed",
    { section: section as EventProperties<"page_viewed">["section"] },
    !counted
  );
  lastSection = section;
  if (counted) return;
  try {
    if (client) countedPage = pathname;
    client?.capture("$pageview", { reviewed: { section } });
  } catch {
    /* Analytics cannot affect navigation. */
  }
}
export async function startAnalytics(next: AnalyticsConfig): Promise<void> {
  if (!allowed()) return;
  return await start(next, "consented");
}

/**
 * For a person who has not accepted (declined, not yet asked in the EU or UK,
 * or a browser signal): ends everything consented and counts page views without
 * cookies or an id. Nothing but PostHog runs, and only where an app has a key.
 */
export async function startCounting(next: AnalyticsConfig): Promise<void> {
  if (allowed()) return;
  // The choice was withdrawn while the page was open: clean up first, once.
  if (mode !== "counting") halt(true);
  if (next.posthog) return await start(next, "counting");
}

async function start(
  next: AnalyticsConfig,
  wanted: "consented" | "counting"
): Promise<void> {
  // A new choice on the same site starts again from nothing.
  if (mode && mode !== wanted) halt(mode === "consented");
  if (config && JSON.stringify(config) !== JSON.stringify(next)) return;
  if (initializing) return await initializing;
  config = next;
  mode = wanted;
  const current = generation;
  const stale = () =>
    current !== generation || (wanted === "consented" && !enabled());
  initializing = (async () => {
    if (wanted === "consented") startGoogleAnalytics(next);
    if (
      next.posthog &&
      ["https://us.i.posthog.com", "https://eu.i.posthog.com"].includes(
        next.posthog.host
      )
    ) {
      const { default: posthog } = await import("posthog-js");
      if (stale()) return;
      client = posthog;
      if (!posthog.__loaded)
        posthog.init(next.posthog.key, {
          api_host: next.posthog.host,
          defaults: "2026-01-30",
          person_profiles: "identified_only",
          // Opting out means counting without storage, not silence. Needs
          // "cookieless tracking" switched on in the PostHog project.
          cookieless_mode: "on_reject",
          capture_pageview: false,
          capture_pageleave: true,
          autocapture: false,
          capture_exceptions: false,
          disable_session_recording: true,
          disable_surveys: true,
          advanced_disable_feature_flags: true,
          advanced_disable_flags: true,
          disable_external_dependency_loading: true,
          persistence: "localStorage",
          cross_subdomain_cookie: false,
          before_send: filterAnalyticsEvent,
        });
      if (wanted === "consented")
        posthog.opt_in_capturing({ captureEventName: false });
      else posthog.opt_out_capturing();
    }
  })().catch(() => {
    /* Network/provider failure leaves the site usable. */
  });
  return await initializing;
}

/**
 * Stops everything on this page, cookieless counting included. Used when the
 * page stops collecting (a member page), so a person who still accepts keeps
 * their stored id and no other open tab is opted out.
 */
export function stopAnalytics(): void {
  halt(!allowed());
  countedPage = null;
}

/** `forget` also opts PostHog out and clears its stored id: a withdrawn choice. */
function halt(forget: boolean): void {
  generation += 1;
  stopGoogleAnalytics(config?.ga4 ?? null);
  config = null;
  initializing = null;
  lastPage = null;
  lastSection = null;
  identifiedId = null;
  mode = null;
  try {
    if (forget) {
      // Order matters: the SDK's reset() also forgets an opt-out.
      client?.reset();
      client?.opt_out_capturing();
    }
  } catch {
    /* Best effort SDK cleanup. */
  }
  // PostHog's stored id goes only when the choice does; GA's always goes.
  const doomed = (name: string) =>
    name.startsWith("_ga") || (forget && name.startsWith("ph_"));
  for (const store of ["localStorage", "sessionStorage"] as const) {
    try {
      for (const key of Object.keys(window[store]))
        if (doomed(key)) window[store].removeItem(key);
    } catch {
      /* Storage can be unavailable. */
    }
  }
  for (const cookie of document.cookie.split(";")) {
    const name = cookie.trim().split("=")[0] ?? "";
    if (!doomed(name)) continue;
    const parts = location.hostname.split(".");
    writeBrowserCookie(`${name}=; Max-Age=0; Path=/`);
    for (let index = 0; index < parts.length - 1; index++)
      writeBrowserCookie(
        `${name}=; Max-Age=0; Path=/; Domain=.${parts.slice(index).join(".")}`
      );
  }
}
