// llms.txt (llmstxt.org) for the Grenada weather alerts hub: the fixed pages
// and every current and past alert the sitemap lists, with its headline.

import { llmsText } from "@barrelsgd/ui/lib/llms-txt";
import { absoluteUrl } from "@barrelsgd/ui/lib/seo";
import type { AlertView } from "@/lib/alerts";
import { SITEMAP_ALERT_LIMIT } from "@/lib/sitemap";

type ListedAlert = Pick<
  AlertView,
  "areas" | "headline" | "identifier" | "sent"
> &
  Partial<
    Pick<
      AlertView,
      | "effective"
      | "endedAt"
      | "expectedFrom"
      | "level"
      | "lifecycle"
      | "msgType"
      | "replacedBy"
      | "startsLater"
    >
  >;

/** Cancelled, replaced or ended: it will not start any more. */
const hasEnded = (alert: ListedAlert) =>
  alert.lifecycle === "CANCELLED" ||
  alert.msgType === "Cancel" ||
  Boolean(alert.endedAt || alert.replacedBy);

function alertLinks(siteUrl: string, alerts: readonly ListedAlert[]) {
  return alerts.map((alert) => ({
    title: alert.headline,
    url: absoluteUrl(
      siteUrl,
      `/alerts/${encodeURIComponent(alert.identifier)}`
    ),
    description: [
      alert.level === "all-clear" ? "All clear: it warns of nothing" : "",
      `Issued ${alert.sent}`,
      alert.expectedFrom && alert.effective
        ? `Warning valid from ${alert.effective}`
        : "",
      alert.startsLater && !alert.expectedFrom && !hasEnded(alert)
        ? `Starts ${alert.effective}`
        : "",
      alert.expectedFrom ? `Expected from ${alert.expectedFrom}` : "",
      alert.areas.join(", "),
    ]
      .filter(Boolean)
      .join(". "),
  }));
}

function activeEmpty(input: {
  readonly active: readonly unknown[] | null;
  readonly activeStale?: boolean;
}): string {
  if (input.active === null) {
    return "The alert feed could not be read just now; check the home page before relying on this list.";
  }
  return input.activeStale
    ? "None in the last copy of the feed, which may be out of date."
    : "No alert is in force right now.";
}

/**
 * The llms.txt body. A list is null when the feed could not be read, and
 * `activeStale` is true when the current-alerts list is an old copy; in both
 * cases the file says so and never claims there is no alert in force.
 */
export function buildLlmsText(
  siteUrl: string,
  input: {
    readonly active: readonly ListedAlert[] | null;
    readonly activeStale?: boolean;
    /** Alerts with a part that has not started; one in force can be here too. */
    readonly later?: readonly ListedAlert[];
    readonly past: readonly ListedAlert[] | null;
  }
): string {
  // Same rule as the sitemap: each identifier once, current alerts first, one
  // cap across both lists.
  const seen = new Set<string>();
  const capped = (alerts: readonly ListedAlert[] | null) =>
    (alerts ?? []).filter((alert) => {
      if (seen.has(alert.identifier) || seen.size >= SITEMAP_ALERT_LIMIT) {
        return false;
      }
      seen.add(alert.identifier);
      return true;
    });
  const active = capped(input.active);
  const inForce = new Set(active.map((alert) => alert.identifier));
  const later = (input.later ?? []).filter(
    (alert) => inForce.has(alert.identifier) || capped([alert]).length > 0
  );
  const past = capped(input.past);
  const unreadable =
    "The alert feed could not be read just now; check the home page before relying on this list.";
  const outOfDate =
    "The alert feed could not be refreshed, so this list may be out of date; check the home page before relying on it.";
  return llmsText({
    name: "Grenada weather alerts",
    summary:
      "Official weather alerts for Grenada, Carriacou and Petite Martinique, issued by the Grenada Meteorological Service.",
    details:
      "Alerts are published in the Common Alerting Protocol (CAP). Machine-readable feeds (CAP, RSS, GeoJSON) are listed on the Feeds page. Issue times below are as published in each alert; Grenada is UTC-4 all year.",
    sections: [
      {
        heading: "Pages",
        links: [
          {
            title: "Alerts in force",
            url: absoluteUrl(siteUrl, "/"),
            description: "every alert in force now.",
          },
          { title: "Alert map", url: absoluteUrl(siteUrl, "/map") },
          { title: "Past alerts", url: absoluteUrl(siteUrl, "/history") },
          {
            title: "Feeds",
            url: absoluteUrl(siteUrl, "/feeds"),
            description: "CAP and RSS feeds for systems that relay alerts.",
          },
          { title: "About these alerts", url: absoluteUrl(siteUrl, "/about") },
        ],
      },
      ...(input.activeStale && input.active !== null
        ? [
            {
              heading: "Feed status",
              links: [],
              empty: outOfDate,
            },
          ]
        : []),
      {
        heading: "Alerts in force",
        links: alertLinks(siteUrl, active),
        empty: activeEmpty(input),
      },
      ...(later.length > 0
        ? [
            {
              heading: "Alerts that start later",
              links: alertLinks(siteUrl, later),
            },
          ]
        : []),
      {
        heading: "Past alerts",
        links: alertLinks(siteUrl, past),
        empty: input.past === null ? unreadable : undefined,
      },
    ],
  });
}
