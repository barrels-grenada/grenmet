"use client";

import { NavigationMenuItem } from "@barrelsgd/ui/components/ui/navigation-menu";
import { NavigationMenu as NavigationMenuPrimitive } from "@base-ui/react/navigation-menu";
import { ArrowRightIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { RefObject } from "react";
import type { AlertsSource, GreenSource } from "@/components/with-alerts";
import { CHECKING_ALERTS, WithStatus } from "@/components/with-alerts";
import type { AlertsResult, GreenStatus } from "@/lib/cap-alerts";
import { alertsDisplayLevel, alertsSummary } from "@/lib/cap-alerts";
import type { NavFeature, NavSection } from "@/lib/nav-sections";
import { isComing, PUBLIC_NAV_SECTIONS } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";
import { WARNING_LEVEL_SURFACE } from "@/lib/warning-level";

interface DesktopNavProps {
  alerts: AlertsSource;
  /** The masthead; the open menu spans its full width, directly below it. */
  anchor: RefObject<HTMLElement | null>;
  green: GreenSource;
}

// On navy: white labels, a 3px lime rule for hover/open, white for the
// current section. nowrap plus tighter padding below xl keeps all seven on
// one line at 1024px.
const TRIGGER =
  "flex h-16 items-center gap-1 whitespace-nowrap border-transparent border-y-3 px-2 font-semibold text-body-base text-gm-text-inverse leading-body-base outline-none hover:border-b-gm-accent focus-visible:ring-2 focus-visible:ring-gm-accent focus-visible:ring-inset data-popup-open:border-b-gm-accent xl:px-3";

const MENU_LINK =
  "block py-1 text-body text-gm-text-inverse/90 leading-body outline-none hover:text-gm-text-inverse hover:underline focus-visible:underline";

/** Says why the status is grey. It is never an all-clear. */
function statusDetail(
  alerts: AlertsResult,
  green: GreenStatus | undefined,
  level: string
): string {
  if (level !== "unknown") {
    return "Live status for Grenada, Carriacou and Petite Martinique.";
  }
  if (alerts.status === "unavailable") {
    return "Warning information cannot be retrieved right now. This is not an all-clear.";
  }
  if (green?.status === "unavailable") {
    return "Green alerts cannot be retrieved right now. This is not an all-clear.";
  }
  if (green?.status === "ok" && green.other > 0) {
    return "GMS alerts are in effect that are not yet listed as warnings. Check the Grenada Meteorological Service.";
  }
  return "Some alerts could not be read. This is not an all-clear.";
}

function AlertsStatusNow({
  alerts,
  green,
}: {
  alerts: AlertsResult;
  green: GreenStatus | undefined;
}) {
  const level = alertsDisplayLevel(alerts, green);
  return (
    <>
      <span
        className={cn(
          "text-body leading-body w-fit rounded-md px-2.5 py-1 font-bold",
          WARNING_LEVEL_SURFACE[level]
        )}
      >
        {alertsSummary(alerts, green)}
      </span>
      <span className="text-body-sm text-gm-text-inverse/80 leading-body-sm">
        {statusDetail(alerts, green, level)}
      </span>
    </>
  );
}

function Featured({
  alerts,
  green,
  feature,
}: {
  alerts: AlertsSource;
  green: GreenSource;
  feature: NavFeature;
}) {
  const card =
    "flex flex-col gap-2 self-start rounded-gm-card bg-gm-navy-panel p-4";
  const eyebrow =
    "font-bold text-gm-text-inverse/75 text-label uppercase leading-label tracking-wider";
  const cta =
    "mt-1 flex items-center gap-1 font-semibold text-body text-gm-accent leading-body hover:underline";

  if (feature.kind === "alerts") {
    return (
      <div className={card}>
        <span className={eyebrow}>Status now</span>
        <WithStatus
          alerts={alerts}
          fallback={
            <span className="bg-gm-text-inverse/10 text-body text-gm-text-inverse leading-body w-fit rounded-md px-2.5 py-1 font-bold">
              {CHECKING_ALERTS}
            </span>
          }
          green={green}
        >
          {(result, outlook) => (
            <AlertsStatusNow alerts={result} green={outlook} />
          )}
        </WithStatus>
        <NavigationMenuPrimitive.Link
          className={cta}
          render={<Link href="/alerts" />}
        >
          See alerts in effect
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </NavigationMenuPrimitive.Link>
      </div>
    );
  }

  const content =
    feature.kind === "forecast"
      ? {
          eyebrow: "Official forecast",
          text: "Morning, midday and evening reports from the GMS forecast desk.",
          cta: "Today's forecast",
          href: "/weather",
        }
      : feature;
  return (
    <div className={card}>
      <span className={eyebrow}>{content.eyebrow}</span>
      <span className="text-body text-gm-text-inverse leading-body">
        {content.text}
      </span>
      <NavigationMenuPrimitive.Link
        className={cta}
        render={<Link href={content.href as Route} />}
      >
        {content.cta}
        <ArrowRightIcon aria-hidden="true" className="size-4" />
      </NavigationMenuPrimitive.Link>
    </div>
  );
}

function Panel({
  alerts,
  green,
  section,
}: {
  alerts: AlertsSource;
  green: GreenSource;
  section: NavSection;
}) {
  // Groups flow into four columns, left to right, like the mockup.
  const columns = [0, 1, 2, 3].map((c) =>
    section.groups.filter((_, i) => i % 4 === c)
  );
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-[repeat(4,minmax(0,1fr))_16rem] gap-x-7 gap-y-5 px-6 pt-6 pb-7 xl:px-8">
      <div className="border-gm-text-inverse/15 col-span-full flex items-baseline gap-4 border-b pb-3">
        <h2 className="font-gm-heading text-gm-display text-gm-text-inverse font-bold tracking-wide uppercase">
          {section.label}
        </h2>
        <p className="text-body text-gm-text-inverse/80 leading-body">
          {section.blurb}
        </p>
        <NavigationMenuPrimitive.Link
          className="text-body text-gm-accent leading-body ml-auto flex items-center gap-1 font-semibold whitespace-nowrap hover:underline"
          render={<Link href={section.href as Route} />}
        >
          All {section.label.toLowerCase()}
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </NavigationMenuPrimitive.Link>
      </div>
      {columns.map((groups, c) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed four-column layout
        <div className="flex flex-col gap-4" key={c}>
          {groups.map((group) => (
            <div key={group.heading}>
              <h3 className="text-gm-text-inverse/70 text-label leading-label mb-1.5 font-bold tracking-wider uppercase">
                {group.heading}
              </h3>
              <ul>
                {group.links.map((link) => (
                  <li key={link.href}>
                    <NavigationMenuPrimitive.Link
                      className={MENU_LINK}
                      render={<Link href={link.href as Route} />}
                    >
                      {link.name}
                      {isComing(link) ? (
                        <span className="text-gm-text-inverse/70 text-label leading-label ml-2 font-bold tracking-wider uppercase">
                          <span aria-hidden="true">Coming</span>
                          <span className="sr-only">, coming soon</span>
                        </span>
                      ) : null}
                    </NavigationMenuPrimitive.Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ))}
      <Featured alerts={alerts} feature={section.featured} green={green} />
    </div>
  );
}

export function DesktopNav({ alerts, anchor, green }: DesktopNavProps) {
  const pathname = usePathname();
  return (
    <NavigationMenuPrimitive.Root aria-label="Main" className="hidden lg:block">
      <NavigationMenuPrimitive.List className="flex items-center">
        {PUBLIC_NAV_SECTIONS.map((section) => {
          const current =
            pathname === section.href ||
            pathname.startsWith(`${section.href}/`);
          return (
            <NavigationMenuItem key={section.label}>
              <NavigationMenuPrimitive.Trigger
                aria-current={current ? "page" : undefined}
                className={cn(TRIGGER, current && "border-b-gm-text-inverse")}
              >
                {/* No chevrons: with them the seven sections overran the header
                    column and slid under the logo (29 Oct 2026). */}
                {section.label}
              </NavigationMenuPrimitive.Trigger>
              <NavigationMenuPrimitive.Content className="w-full">
                <Panel alerts={alerts} green={green} section={section} />
              </NavigationMenuPrimitive.Content>
            </NavigationMenuItem>
          );
        })}
      </NavigationMenuPrimitive.List>

      <NavigationMenuPrimitive.Portal>
        <NavigationMenuPrimitive.Positioner
          anchor={anchor}
          className="isolate z-50 h-(--positioner-height) w-(--anchor-width) data-instant:transition-none"
          side="bottom"
          sideOffset={0}
        >
          <NavigationMenuPrimitive.Popup className="bg-gm-navy-raised shadow-card h-(--popup-height) w-(--popup-width) transition-[opacity,height] duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0">
            <NavigationMenuPrimitive.Viewport className="relative size-full overflow-hidden" />
          </NavigationMenuPrimitive.Popup>
        </NavigationMenuPrimitive.Positioner>
      </NavigationMenuPrimitive.Portal>
    </NavigationMenuPrimitive.Root>
  );
}
