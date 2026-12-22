import { TriangleAlertIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { AlertsResult } from "@/lib/cap-alerts";
import { alertsLevel, severityLevel } from "@/lib/cap-alerts";
import { formatWarningTime, warningHref } from "@/lib/warning-detail";

/**
 * Red "take action now" band above the sky hero. Renders only when a live
 * CAP alert (status Actual) is at the take-action level, and shows exactly
 * what the alert says — never a sample. Lower levels stay in the ribbon.
 */
export function WarningTakeover({ alerts }: { alerts: AlertsResult }) {
  if (alerts.status !== "ok" || alertsLevel(alerts) !== "take-action") {
    return null;
  }
  const urgent = alerts.groups
    .flatMap((group) => group.alerts)
    .filter(
      (alert) =>
        alert.status === "Actual" &&
        severityLevel(alert.severity) === "take-action"
    );

  return (
    <section
      aria-labelledby="takeover-title"
      className="border-gm-risk-red bg-background border-b-6"
    >
      <div className="mx-auto grid max-w-6xl gap-4 px-4 py-6 sm:px-6 xl:px-8">
        <p className="bg-gm-warning-red-bg text-gm-warning-red-fg text-label leading-label flex w-fit items-center gap-2 rounded px-2.5 py-1 font-bold tracking-wider uppercase">
          <TriangleAlertIcon aria-hidden="true" className="size-4" />
          Take action now
        </p>
        <h2
          className="font-gm-display text-gm-display text-gm-heading font-bold tracking-wide text-balance uppercase"
          id="takeover-title"
        >
          {urgent.length === 1
            ? urgent[0]?.event
            : `${urgent.length} warnings need action now`}
        </h2>
        <ul className="grid gap-3 md:grid-cols-2">
          {urgent.map((alert) => (
            <li
              className="rounded-gm-card border-gm-border border-l-gm-risk-red border border-l-6 p-4"
              key={alert.identifier}
            >
              <p className="text-body-base text-gm-heading leading-body-base font-bold">
                {alert.headline}
              </p>
              <dl className="text-body leading-body mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="text-gm-text-secondary font-semibold">Where</dt>
                <dd>
                  {alert.areas.length > 0
                    ? alert.areas.join(", ")
                    : "Grenada, Carriacou and Petite Martinique"}
                </dd>
                {alert.starts ? (
                  <>
                    <dt className="text-gm-text-secondary font-semibold">
                      From
                    </dt>
                    <dd>{formatWarningTime(alert.starts)}</dd>
                  </>
                ) : null}
                <dt className="text-gm-text-secondary font-semibold">Until</dt>
                <dd>
                  {formatWarningTime(alert.expires) ?? "Until further notice"}
                </dd>
              </dl>
              <Link
                className="bg-gm-warning-red-bg text-body text-gm-warning-red-fg leading-body mt-3 inline-flex h-11 items-center rounded-md px-4 font-bold"
                href={warningHref(alert.identifier) as Route}
              >
                Read the warning
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
