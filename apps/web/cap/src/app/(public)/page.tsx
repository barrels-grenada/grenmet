import { EventIconsCredit } from "@barrelsgd/gms/components/event-icon";
import { JsonLd } from "@barrelsgd/ui/components/json-ld";
import { websiteJsonLd } from "@barrelsgd/ui/lib/seo";
import type { Metadata } from "next";
import Link from "next/link";
import { AlertCard } from "@/components/alert-card";
import { FeedStatus } from "@/components/feed-status";
import {
  overallLevel,
  splitActive,
  statusLine,
  WARNING_LEVEL_SURFACE,
} from "@/lib/alerts";
import { fetchActive } from "@/lib/cap-api";
import { env } from "@/lib/env";
import { fetchEventIcons } from "@/lib/event-icons";

// Rendered per request so a build never bakes in a feed answer; the edge
// caches the result for a minute (next.config.ts).
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Grenada weather alerts",
  description:
    "Official weather alerts for Grenada, Carriacou and Petite Martinique, issued by the Grenada Meteorological Service.",
  alternates: { canonical: "/" },
};

export default async function HomePage() {
  const now = new Date();
  // Started now so the icon request runs beside the alert request.
  const iconsRequest = fetchEventIcons();
  const result = await fetchActive();
  const icons = await iconsRequest;
  const hasData = result.status === "ok" || result.status === "stale";
  const split = hasData
    ? splitActive(result.data, now)
    : { actual: [], later: [] };
  const { actual, later } = split;
  // Grey, not green, while the only warnings are still to start.
  const level =
    actual.length === 0 && later.length > 0 ? "unknown" : overallLevel(actual);

  return (
    <div className="space-y-6">
      <JsonLd
        data={websiteJsonLd({
          name: "Grenada weather alerts",
          siteUrl: env.NEXT_PUBLIC_SITE_URL,
          description:
            "Official weather alerts for Grenada, issued by the Grenada Meteorological Service.",
        })}
      />
      <h1 className="text-gm-heading text-heading-lg font-semibold">
        Active weather alerts
      </h1>

      <FeedStatus now={now} result={result} />

      {hasData ? (
        <section aria-labelledby="status-heading" className="space-y-4">
          <h2 className="sr-only" id="status-heading">
            Current status
          </h2>
          <p
            className={`rounded-gm-card text-heading-sm p-4 font-bold ${WARNING_LEVEL_SURFACE[level]}`}
          >
            {statusLine(split)}
          </p>

          {actual.length === 0 ? (
            <p className="text-body text-gm-text-secondary">
              {later.length === 0
                ? "There are no weather alerts in effect for Grenada, Carriacou and Petite Martinique at the time shown above."
                : "No alert is in effect yet at the time shown above. Read now where and when it starts."}
            </p>
          ) : (
            <ul className="space-y-4">
              {actual.map((view) => (
                <li key={view.identifier}>
                  <AlertCard heading="h2" icons={icons} now={now} view={view} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {later.length > 0 ? (
        <section aria-labelledby="later-heading" className="space-y-4">
          <h2
            className="text-gm-heading text-heading-sm font-semibold"
            id="later-heading"
          >
            Alerts that start later
          </h2>
          <ul className="space-y-4">
            {later.map((view) => (
              <li key={view.identifier}>
                <AlertCard icons={icons} now={now} view={view} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <nav aria-label="More ways to see alerts" className="text-body-sm">
        <ul className="flex flex-wrap gap-x-5 gap-y-1">
          <li>
            <Link
              className="text-gm-blue-ink inline-flex min-h-11 items-center underline"
              href="/map"
            >
              See alerts on a map
            </Link>
          </li>
          <li>
            <Link
              className="text-gm-blue-ink inline-flex min-h-11 items-center underline"
              href="/history"
            >
              Past alerts
            </Link>
          </li>
          <li>
            <Link
              className="text-gm-blue-ink inline-flex min-h-11 items-center underline"
              href="/feeds"
            >
              Feeds for apps and agencies
            </Link>
          </li>
          <li>
            <a
              className="text-gm-blue-ink inline-flex min-h-11 items-center underline"
              href={`${env.GMS_SITE_URL}/alerts/get-alerts`}
            >
              How to get alerts
            </a>
          </li>
        </ul>
      </nav>
      <EventIconsCredit
        catalogue={icons}
        className="text-body-sm text-gm-text-secondary"
      />
    </div>
  );
}
