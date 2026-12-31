"use client";

import { TriangleAlertIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { EndPassed, useInForce } from "@/components/in-force";
import type { AlertsResult } from "@/lib/cap-alerts";
import { severityLevel } from "@/lib/cap-alerts";
import { formatWarningTime, warningHref } from "@/lib/warning-detail";

const urgentIn = (result: AlertsResult) =>
  result.status === "ok"
    ? result.groups
        .flatMap((group) => group.alerts)
        .filter(
          (alert) =>
            alert.status === "Actual" &&
            severityLevel(alert.severity) === "take-action"
        )
    : [];

/**
 * Shows red warnings above the sky hero. Lower levels stay in the ribbon.
 * On a stopped page, the cards stay even when the current level is unknown.
 */
export function WarningTakeover({ alerts: read }: { alerts: AlertsResult }) {
  const alerts = useInForce(read);
  const cards = urgentIn(read);
  if (cards.length === 0) return null;
  const unavailable = alerts.status === "unavailable";
  const known = urgentIn(alerts);
  let title = "Last read warnings";
  if (!unavailable) {
    title = alerts.mayBeMore
      ? "Warnings need action now"
      : `${known.length} warnings need action now`;
    if (known.length === 1 && known[0]) title = known[0].event;
  }

  return (
    <section
      aria-labelledby="takeover-title"
      className={`bg-background border-b-6 ${unavailable ? "border-gm-border" : "border-gm-risk-red"}`}
    >
      <div className="ui-column grid gap-4 py-6">
        {!unavailable && (
          <p className="ui-kicker bg-gm-warning-red-bg text-gm-warning-red-fg flex w-fit items-center gap-2 rounded px-3 py-1">
            <TriangleAlertIcon aria-hidden="true" className="size-4" />
            Take action now
          </p>
        )}
        <h2
          className="font-gm-heading text-gm-display text-gm-heading font-bold tracking-wide text-balance uppercase"
          id="takeover-title"
        >
          {title}
        </h2>
        <ul className="grid gap-3 md:grid-cols-2">
          {cards.map((alert) => (
            <li
              className="ui-card border-l-gm-risk-red border-l-6 p-4"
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
                <dt className="text-gm-text-secondary font-semibold">Until</dt>
                <dd>
                  {formatWarningTime(alert.expires) ?? "Until further notice"}{" "}
                  <EndPassed time={alert.expires} />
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
