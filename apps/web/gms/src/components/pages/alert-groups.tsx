import {
  EventIcon,
  type EventIconCatalogue,
  EventIconsCredit,
  eventIconFor,
} from "@barrelsgd/gms/components/event-icon";
import { ArrowRightIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import {
  type AlertsResult,
  type HazardGroup,
  type PublicAlert,
  severityLevel,
} from "@/lib/cap-alerts";
import { cn } from "@/lib/utils";
import {
  formatWarningTime,
  hasWarningPage,
  warningHref,
} from "@/lib/warning-detail";
import {
  WARNING_LEVEL_SURFACE,
  WARNING_LEVEL_SWATCH,
  warningLevelHeading,
} from "@/lib/warning-level";

/**
 * One warning: a level stripe, the level in words, then what, where and
 * until when — the same fields in the same order on every card. Colour comes
 * from `severityLevel`, so a card always matches the header pill.
 */
function AlertCard({
  alert,
  icons,
}: {
  alert: PublicAlert;
  icons: EventIconCatalogue | null;
}) {
  const icon = eventIconFor(icons, alert.event);
  const level = severityLevel(alert.severity);
  const until = formatWarningTime(alert.expires);
  const linked = hasWarningPage(alert.status);
  const frame =
    "rounded-gm-card border-gm-border bg-background grid grid-cols-[6px_minmax(0,1fr)] overflow-hidden border";
  return (
    <li>
      {linked ? (
        <Link
          className={`group hover:border-gm-blue-ink focus-visible:border-gm-blue-ink ${frame}`}
          href={warningHref(alert.identifier) as Route}
        >
          <span aria-hidden="true" className={WARNING_LEVEL_SWATCH[level]} />
          <span className="flex min-w-0 flex-col gap-2 p-4 lg:p-5">
            <span
              className={cn(
                "text-label leading-label w-fit rounded px-2 py-0.5 font-bold tracking-wider uppercase",
                WARNING_LEVEL_SURFACE[level]
              )}
            >
              {warningLevelHeading(level)}
            </span>
            {linked ? null : (
              <span className="text-label leading-label border-gm-border w-fit rounded border px-2 py-0.5 font-bold tracking-wider uppercase">
                {alert.status}: not a live warning
              </span>
            )}
            <span className="text-gm-heading text-heading-sm leading-heading-sm flex items-center gap-2 font-bold group-hover:underline">
              <EventIcon className="size-6 shrink-0" icon={icon} />
              {alert.event}
            </span>
            <span className="text-body-base leading-body-base">
              {alert.headline}
            </span>
            <span className="text-body leading-body grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <span className="text-gm-text-secondary font-semibold">
                Where
              </span>
              <span>
                {alert.areas.length > 0
                  ? alert.areas.join(", ")
                  : "Grenada, Carriacou and Petite Martinique"}
              </span>
              <span className="text-gm-text-secondary font-semibold">
                Until
              </span>
              <span>{until ?? "Until further notice"}</span>
            </span>
            {linked ? (
              <span className="text-body text-gm-blue-ink leading-body flex items-center gap-1 font-semibold">
                Full warning
                <ArrowRightIcon aria-hidden="true" className="size-4" />
              </span>
            ) : null}
          </span>
        </Link>
      ) : (
        <div className={frame}>
          <span aria-hidden="true" className={WARNING_LEVEL_SWATCH[level]} />
          <span className="flex min-w-0 flex-col gap-2 p-4 lg:p-5">
            <span
              className={cn(
                "text-label leading-label w-fit rounded px-2 py-0.5 font-bold tracking-wider uppercase",
                WARNING_LEVEL_SURFACE[level]
              )}
            >
              {warningLevelHeading(level)}
            </span>
            {linked ? null : (
              <span className="text-label leading-label border-gm-border w-fit rounded border px-2 py-0.5 font-bold tracking-wider uppercase">
                {alert.status}: not a live warning
              </span>
            )}
            <span className="text-gm-heading text-heading-sm leading-heading-sm flex items-center gap-2 font-bold group-hover:underline">
              <EventIcon className="size-6 shrink-0" icon={icon} />
              {alert.event}
            </span>
            <span className="text-body-base leading-body-base">
              {alert.headline}
            </span>
            <span className="text-body leading-body grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <span className="text-gm-text-secondary font-semibold">
                Where
              </span>
              <span>
                {alert.areas.length > 0
                  ? alert.areas.join(", ")
                  : "Grenada, Carriacou and Petite Martinique"}
              </span>
              <span className="text-gm-text-secondary font-semibold">
                Until
              </span>
              <span>{until ?? "Until further notice"}</span>
            </span>
            {linked ? (
              <span className="text-body text-gm-blue-ink leading-body flex items-center gap-1 font-semibold">
                Full warning
                <ArrowRightIcon aria-hidden="true" className="size-4" />
              </span>
            ) : null}
          </span>
        </div>
      )}
    </li>
  );
}

function GroupCard({
  group,
  icons,
}: {
  group: HazardGroup;
  icons: EventIconCatalogue | null;
}) {
  return (
    <section aria-label={group.name}>
      <h3 className="text-gm-text-secondary text-label leading-label mb-2 font-bold tracking-wider uppercase">
        {group.name}
      </h3>
      <ul className="flex flex-col gap-3">
        {group.alerts.map((alert) => (
          <AlertCard alert={alert} icons={icons} key={alert.identifier} />
        ))}
      </ul>
    </section>
  );
}

/**
 * Renders live CAP groups. When the feed is unavailable the wording matches
 * the masthead ribbon deliberately: an unreachable feed must never be presented as
 * "no alerts in effect".
 */
export function AlertGroups({
  emptyLabel = "There are no alerts in effect for Grenada, Carriacou or Petite Martinique.",
  icons = null,
  only,
  result,
}: {
  emptyLabel?: string;
  /** OCHA event icons; null (flag off or unread) draws none and no credit. */
  icons?: EventIconCatalogue | null;
  only?: readonly string[];
  result: AlertsResult;
}) {
  if (result.status === "unavailable") {
    return (
      <div className="rounded-gm-card border-gm-risk-amber bg-gm-surface border p-4 lg:p-5">
        <p className="text-body text-gm-text-secondary leading-body">
          Warning information cannot be retrieved right now. This does not mean
          there are no warnings in effect — check the Grenada Meteorological
          Service directly.
        </p>
      </div>
    );
  }

  const groups = only
    ? result.groups.filter((group) => only.includes(group.name))
    : result.groups;
  const total = groups.reduce((sum, group) => sum + group.alerts.length, 0);

  if (total === 0) {
    return (
      <div className="rounded-gm-card border-gm-border bg-background border p-4 lg:p-5">
        <p className="text-body text-gm-text-secondary leading-body">
          {emptyLabel}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {groups
        .filter((group) => group.alerts.length > 0)
        .map((group) => (
          <GroupCard group={group} icons={icons} key={group.name} />
        ))}
      <EventIconsCredit
        catalogue={
          groups.some((group) =>
            group.alerts.some((alert) => eventIconFor(icons, alert.event))
          )
            ? icons
            : null
        }
        className="text-body-sm text-gm-text-secondary leading-body-sm"
      />
    </div>
  );
}
