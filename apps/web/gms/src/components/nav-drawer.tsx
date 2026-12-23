"use client";

import { Accordion } from "@base-ui/react/accordion";
import {
  AnchorIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlaneIcon,
  RadarIcon,
  TornadoIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AlertsSource, GreenSource } from "@/components/with-alerts";
import { CHECKING_ALERTS, WithStatus } from "@/components/with-alerts";
import { alertsDisplayLevel, alertsSummary } from "@/lib/cap-alerts";
import { isComing, PUBLIC_NAV_SECTIONS } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";
import { WARNING_LEVEL_SURFACE } from "@/lib/warning-level";

const QUICK_LINKS = [
  { href: "/weather/radar", label: "Radar", Icon: RadarIcon },
  { href: "/weather/tropics", label: "Tropics", Icon: TornadoIcon },
  { href: "/services/aviation", label: "For pilots", Icon: PlaneIcon },
  { href: "/marine/forecast", label: "For mariners", Icon: AnchorIcon },
] as const;

/**
 * The exit fade is CSS (`gm-menu-out` in globals.css, 0.15 s). The menu leaves
 * the page when that animation ends; this limit removes it if the event never
 * arrives (a browser that drops the animation, a hidden tab).
 */
const EXIT_LIMIT_MS = 300;

/**
 * Whether the closing menu should stay for its fade. False for a visitor who
 * asked for reduced motion (the CSS then has no animation to wait for) and
 * where the question cannot be asked.
 */
function fadesOut(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface NavDrawerProps {
  /** Live warning status, shown as a tag on the Alerts section. */
  alerts?: AlertsSource;
  /** The GMS outlook's Green counts for that tag, read separately. */
  green?: GreenSource;
  onClose: () => void;
  open: boolean;
  /** Viewport y of the header's bottom edge; the menu opens beneath it. */
  top?: number;
}

function AlertsTag({
  children,
  className,
}: {
  children: React.ReactNode;
  className: string;
}) {
  return (
    <span
      className={cn(
        "text-caption leading-caption truncate rounded-md px-2 py-0.5 font-bold",
        className
      )}
    >
      {children}
    </span>
  );
}

export function NavDrawer({
  alerts,
  green,
  open,
  onClose,
  top = 0,
}: NavDrawerProps) {
  // The menu stays on the page while it fades out, then is removed.
  const [leaving, setLeaving] = useState(false);
  // Reopened part-way through its fade-out: shown at once, not faded in again
  // from nothing (that would flash).
  const [resumed, setResumed] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setResumed(open && leaving);
    setLeaving(!open && fadesOut());
  }

  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!(leaving && sheet)) return;
    const done = () => setLeaving(false);
    // Only the sheet's own fade counts, not an animation inside it.
    const onEnd = (event: AnimationEvent) => {
      if (event.target === sheet) done();
    };
    sheet.addEventListener("animationend", onEnd);
    const limit = window.setTimeout(done, EXIT_LIMIT_MS);
    return () => {
      sheet.removeEventListener("animationend", onEnd);
      window.clearTimeout(limit);
    };
  }, [leaving]);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    if (open) document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!(open || leaving)) return null;

  return (
    <div
      aria-label="Site menu"
      className="gm-menu-sheet bg-background fixed inset-x-0 bottom-0 z-30 flex flex-col"
      data-resumed={resumed ? "" : undefined}
      data-state={open ? "open" : "closed"}
      id="site-menu"
      ref={sheetRef}
      role="dialog"
      style={{ top }}
    >
      <div className="flex h-full flex-col">
        {/* Brand accent line under the navy header */}
        <div className="flex h-1 w-full shrink-0">
          <div className="bg-gm-blue h-full flex-[55]" />
          <div className="bg-gm-sky h-full flex-[25]" />
          <div className="bg-gm-accent h-full flex-[20]" />
        </div>

        <div className="border-gm-border grid shrink-0 grid-cols-4 gap-1 border-b px-2 py-2">
          {QUICK_LINKS.map(({ href, label, Icon }) => (
            <a
              className="text-caption text-gm-heading leading-caption hover:bg-gm-surface flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg px-1 text-center font-semibold"
              href={href}
              key={href}
              onClick={onClose}
            >
              <Icon aria-hidden="true" className="text-gm-sky-ink size-5" />
              {label}
            </a>
          ))}
        </div>

        {/* Nav body */}
        <nav aria-label="Site sections" className="flex-1 overflow-y-auto pb-9">
          <Accordion.Root>
            {PUBLIC_NAV_SECTIONS.map((section, i) => (
              <div key={section.label}>
                <Accordion.Item value={section.label}>
                  <Accordion.Header className="flex">
                    <Accordion.Trigger
                      className={cn(
                        "group h-header flex w-full items-center justify-between pr-5 pl-6",
                        i > 0 && "border-gm-border border-t"
                      )}
                    >
                      {/* Base UI's Accordion.Trigger marks the open state
                          with data-panel-open, not data-open. */}
                      <span className="flex min-w-0 items-center gap-3">
                        <span className="text-gm-text-primary text-heading-md leading-heading-md group-data-panel-open:text-gm-heading font-normal group-data-panel-open:font-semibold">
                          {section.label}
                        </span>
                        {/* The live warning status rides on the Alerts
                            section instead of a row of its own. */}
                        {section.href === "/alerts" && alerts && green && (
                          <WithStatus
                            alerts={alerts}
                            fallback={
                              <AlertsTag className="bg-gm-surface-muted text-gm-text-secondary">
                                {CHECKING_ALERTS}
                              </AlertsTag>
                            }
                            green={green}
                          >
                            {(result, outlook) => (
                              <AlertsTag
                                className={
                                  WARNING_LEVEL_SURFACE[
                                    alertsDisplayLevel(result, outlook)
                                  ]
                                }
                              >
                                {alertsSummary(result, outlook)}
                              </AlertsTag>
                            )}
                          </WithStatus>
                        )}
                      </span>
                      <div className="flex size-11 items-center justify-center">
                        <ChevronDownIcon className="text-gm-text-muted group-data-panel-open:text-gm-heading size-6 transition-transform duration-150 group-data-panel-open:rotate-180 motion-reduce:transition-none" />
                      </div>
                    </Accordion.Trigger>
                  </Accordion.Header>
                  {
                    <Accordion.Panel
                      className="overflow-hidden transition-[height] duration-150 ease-out motion-reduce:transition-none"
                      style={
                        {
                          height: "var(--accordion-panel-height, 0)",
                        } as React.CSSProperties
                      }
                    >
                      {/* Phones get short lists: group headings for
                          context (two "Heat" links mean different things),
                          but no descriptions; the desktop mega menu keeps
                          those. */}
                      <a
                        className="text-body-base text-gm-blue-ink leading-body-base flex min-h-11 items-center gap-1 px-6 font-semibold"
                        href={section.href}
                        onClick={onClose}
                      >
                        All {section.label.toLowerCase()}
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="size-4"
                        />
                      </a>
                      {section.groups.map((group) => (
                        <div className="pb-1" key={group.heading}>
                          <p className="text-caption text-gm-text-muted leading-caption px-6 pt-3 pb-1 font-semibold tracking-wider uppercase">
                            {group.heading}
                          </p>
                          <ul>
                            {group.links.map((link) => (
                              <li key={link.href}>
                                <a
                                  className="text-body-base text-gm-text-primary leading-body-base hover:bg-gm-surface flex min-h-11 items-center py-2 pr-5 pl-10"
                                  href={link.href}
                                  onClick={onClose}
                                >
                                  {link.name}
                                  {isComing(link) ? (
                                    <span className="text-gm-text-muted text-label leading-label ml-2 font-bold tracking-wider uppercase">
                                      <span aria-hidden="true">Coming</span>
                                      <span className="sr-only">
                                        , coming soon
                                      </span>
                                    </span>
                                  ) : null}
                                </a>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </Accordion.Panel>
                  }
                </Accordion.Item>
              </div>
            ))}
          </Accordion.Root>
        </nav>
      </div>
    </div>
  );
}
