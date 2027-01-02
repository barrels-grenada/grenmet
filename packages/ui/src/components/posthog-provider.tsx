"use client";

import { usePathname } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import type { PublicApp } from "../lib/analytics-policy";
import {
  analyticsAllowedOnPath,
  configForOrigin,
  pageSection,
} from "../lib/analytics-policy";
import {
  captureMarkedLink,
  capturePage,
  identifyUser,
  resetIdentity,
  setCountOnly,
  startAnalytics,
  startCounting,
  stopAnalytics,
} from "../lib/analytics-runtime";
import type { ConsentChoice } from "../lib/consent";
import { defaultConsentForCountry } from "../lib/consent";
import {
  analyticsAllowed,
  browserOptOut,
  onConsentChange,
  readSavedConsent,
} from "../lib/consent-store";
import { readPublicEnv } from "../lib/public-env";
import { ConsentPrompt } from "./consent-prompt";

export { filterAnalyticsEvent } from "../lib/analytics-runtime";

/**
 * Sites that set no cookie of their own (`apps/web/elections/AGENTS.md`):
 * their choice is written to the site's local key only, as before #2703.
 */
const LOCAL_ONLY_APPS: readonly PublicApp[] = ["elections"];

/**
 * This origin's analytics settings. The release and the PostHog project key
 * come from the app's own server at run time (`/runtime-env.js`, #2637): the
 * image is built once without them and re-tagged for each environment.
 */
function configForBrowser(app: PublicApp) {
  return configForOrigin(
    app,
    location.origin,
    readPublicEnv("NEXT_PUBLIC_RELEASE"),
    {
      key: readPublicEnv("NEXT_PUBLIC_POSTHOG_KEY"),
      host: readPublicEnv("NEXT_PUBLIC_POSTHOG_HOST"),
    }
  );
}

const TRACE_COUNTRY = /^loc=(\w{2})$/mu;

/**
 * The starting choice for a static site, which has no server to read the
 * visitor's country. Cloudflare answers `/cdn-cgi/trace` on every site it
 * serves with a `loc=` line. Anything that goes wrong reads as declined.
 */
async function countryDefault(): Promise<ConsentChoice> {
  try {
    const response = await fetch("/cdn-cgi/trace", {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const text = response.ok ? await response.text() : "";
    return defaultConsentForCountry(TRACE_COUNTRY.exec(text)?.[1]);
  } catch {
    return "declined";
  }
}

/**
 * Starts the optional collectors (Google Analytics, PostHog) when analytics is
 * accepted. Otherwise only PostHog's cookieless page count runs. Renders
 * nothing: the question itself is `ConsentPrompt`.
 */
function PublicAnalytics({
  app,
  userId,
  countOnly,
}: {
  app: PublicApp;
  userId?: string | null;
  countOnly: boolean;
}) {
  const pathname = usePathname();
  // Null until the choice is read, so a visit is never counted both ways.
  const [preference, setPreference] = useState<boolean | null>(null);
  useEffect(() => {
    const update = () => setPreference(analyticsAllowed());
    update();
    const unsubscribe = onConsentChange(update);
    // A choice also lapses with time while the page stays open.
    const timer = window.setInterval(update, 60_000);
    return () => {
      stopAnalytics();
      unsubscribe();
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    let active = true;
    const config = configForBrowser(app);
    if (preference !== null && config) {
      setCountOnly(countOnly);
      const begin = preference && !countOnly ? startAnalytics : startCounting;
      // Neither rejects: provider failures are swallowed.
      void begin(config).then(() => {
        if (!active) return;
        // Signed in: link to the Barrels user ID. Signed out: forget it.
        // Both do nothing for a person who has not accepted.
        if (userId) identifyUser(userId);
        else resetIdentity();
        if (!pathname) return;
        capturePage(pathname, pageSection(pathname));
      });
    }
    return () => {
      active = false;
    };
  }, [app, preference, pathname, userId, countOnly]);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link =
        event.target instanceof Element
          ? event.target.closest("a[data-analytics-event]")
          : null;
      if (link instanceof HTMLAnchorElement) captureMarkedLink(link);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  return null;
}

/**
 * On a route that collects nothing, a Decline still clears what an earlier
 * page stored. Only an explicit Decline or a browser signal: before the
 * country is known, "not accepted" says nothing about the person.
 */
function ForgetOnDecline() {
  useEffect(() => {
    const forget = () => {
      if (readSavedConsent() === "declined" || browserOptOut()) stopAnalytics();
    };
    forget();
    return onConsentChange(forget);
  }, []);
  return null;
}

/** Collection is limited to an app's public routes; the prompt is not. */
function AnalyticsForRoute({
  app,
  userId,
  countOnly,
}: {
  app: PublicApp;
  userId?: string | null;
  countOnly: boolean;
}) {
  const pathname = usePathname();
  if (!pathname) return null;
  return analyticsAllowedOnPath(app, pathname) ? (
    <PublicAnalytics app={app} countOnly={countOnly} userId={userId} />
  ) : (
    <ForgetOnDecline />
  );
}

/**
 * Public apps pass `app`: they get the privacy prompt on every route and the
 * optional collectors on their public routes after Accept. The `apiKey` and
 * `apiHost` props are deliberately ignored: a site's PostHog key comes from
 * `/runtime-env.js`. A mount without `app` (staff tools) shows no prompt and
 * never collects browser analytics.
 */
export function PostHogProvider({
  children,
  app,
  privacyHref,
  userId,
  countOnly = false,
  regionDefault,
  detectRegion = false,
}: {
  children: React.ReactNode;
  app?: PublicApp;
  /**
   * "accepted" outside the EU and UK (`defaultConsentForCountry` of the
   * `CF-IPCountry` header). Apps that collect pass this or `detectRegion`.
   */
  regionDefault?: ConsentChoice;
  /** For a static site: ask Cloudflare for the country in the browser. */
  detectRegion?: boolean;
  /** The signed-in person's opaque Barrels user ID, never an email or name. Null or absent when signed out. */
  userId?: string | null;
  /** Count the visit and nothing more, whatever the choice (a signed-in member recorded as under 13, ADR-0085). */
  countOnly?: boolean;
  /** The app's privacy page, linked from the prompt when it has one. */
  privacyHref?: string;
  apiKey?: string;
  apiHost?: string;
}) {
  // Undefined while the country is being asked for; nothing starts until then.
  const [detected, setDetected] = useState<ConsentChoice | null | undefined>(
    detectRegion ? undefined : null
  );
  useEffect(() => {
    if (!detectRegion) return;
    // A saved choice decides by itself: no need to ask, and no wait.
    if (readSavedConsent() !== null) {
      setDetected(null);
      return;
    }
    let active = true;
    void countryDefault().then((choice) => {
      if (active) setDetected(choice);
    });
    return () => {
      active = false;
    };
  }, [detectRegion]);
  const region = regionDefault ?? detected;
  return (
    <>
      {children}
      {app ? (
        <>
          {detected === undefined ? null : (
            <Suspense fallback={null}>
              <AnalyticsForRoute
                app={app}
                countOnly={countOnly}
                userId={userId}
              />
            </Suspense>
          )}
          <ConsentPrompt
            localOnly={LOCAL_ONLY_APPS.includes(app)}
            privacyHref={privacyHref}
            regionDefault={region ?? null}
          />
        </>
      ) : null}
    </>
  );
}
