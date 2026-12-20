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
  startAnalytics,
  stopAnalytics,
} from "../lib/analytics-runtime";
import { analyticsAllowed, onConsentChange } from "../lib/consent-store";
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

/**
 * Starts the optional collectors (Google Analytics, PostHog) once the person
 * has accepted, and stops them when the choice is withdrawn. Renders nothing:
 * the question itself is `ConsentPrompt`.
 */
function PublicAnalytics({
  app,
  userId,
}: {
  app: PublicApp;
  userId?: string | null;
}) {
  const pathname = usePathname();
  const [preference, setPreference] = useState(false);
  useEffect(() => {
    const update = () => {
      const allowed = analyticsAllowed();
      setPreference(allowed);
      if (!allowed) stopAnalytics();
    };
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
    if (preference && config)
      // startAnalytics() swallows provider failures, so it never rejects.
      void startAnalytics(config).then(() => {
        if (!active) return;
        // Signed in: link to the Barrels user ID. Signed out: forget it.
        if (userId) identifyUser(userId);
        else resetIdentity();
        if (!pathname) return;
        capturePage(pathname, pageSection(pathname));
      });
    return () => {
      active = false;
    };
  }, [app, preference, pathname, userId]);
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

/** Collection is limited to an app's public routes; the prompt is not. */
function AnalyticsForRoute({
  app,
  userId,
}: {
  app: PublicApp;
  userId?: string | null;
}) {
  const pathname = usePathname();
  return pathname && analyticsAllowedOnPath(app, pathname) ? (
    <PublicAnalytics app={app} userId={userId} />
  ) : null;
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
}: {
  children: React.ReactNode;
  app?: PublicApp;
  /** The signed-in person's opaque Barrels user ID, never an email or name. Null or absent when signed out. */
  userId?: string | null;
  /** The app's privacy page, linked from the prompt when it has one. */
  privacyHref?: string;
  apiKey?: string;
  apiHost?: string;
}) {
  return (
    <>
      {children}
      {app ? (
        <>
          <Suspense fallback={null}>
            <AnalyticsForRoute app={app} userId={userId} />
          </Suspense>
          <ConsentPrompt
            localOnly={LOCAL_ONLY_APPS.includes(app)}
            privacyHref={privacyHref}
          />
        </>
      ) : null}
    </>
  );
}
