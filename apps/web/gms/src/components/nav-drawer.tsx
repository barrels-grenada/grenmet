"use client";

import { Accordion } from "@base-ui/react/accordion";
import {
  AnchorIcon,
  ArrowRightIcon,
  BellIcon,
  ChevronDownIcon,
  InfoIcon,
  PhoneIcon,
  PlaneIcon,
  SatelliteIcon,
  TornadoIcon,
} from "lucide-react";
import { usePathname } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { Temperature } from "@/components/measure";
import { sectionIcon } from "@/components/section-icon";
import { BrandIcon, SOCIAL } from "@/components/social-links";
import type { AlertsSource, GreenSource } from "@/components/with-alerts";
import { CHECKING_ALERTS, WithStatus } from "@/components/with-alerts";
import { alertsDisplayLevel, alertsSummary } from "@/lib/cap-alerts";
import type { MenuNow } from "@/lib/menu-now";
import type { NavSection } from "@/lib/nav-sections";
import { PUBLIC_NAV_SECTIONS } from "@/lib/nav-sections";
import { WARNING_LEVEL_SURFACE } from "@/lib/warning-level";

const QUICK_LINKS = [
  { href: "/weather/satellite", label: "Satellite", Icon: SatelliteIcon },
  { href: "/weather/tropics", label: "Tropics", Icon: TornadoIcon },
  { href: "/services/aviation", label: "Pilots", Icon: PlaneIcon },
  { href: "/marine/forecast", label: "Mariners", Icon: AnchorIcon },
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

/** The place of a row in the order the menu comes in. */
const rowStyle = (row: number) => ({ "--row": row }) as CSSProperties;

/** What is happening now in a section, or null for what is inside it. */
function liveLine(href: string, now: MenuNow | null): ReactNode {
  if (href === "/weather" && now?.weather)
    return (
      <>
        <Temperature showUnit value={now.weather.temperature} /> now
        {now.weather.sky && ` · ${now.weather.sky}`}
      </>
    );
  if (href === "/marine" && now?.sea) return now.sea;
  return null;
}

function AlertsLine({
  alerts,
  green,
}: {
  alerts: AlertsSource;
  green: GreenSource;
}) {
  const tag = "text-caption leading-caption rounded-md px-1.5 py-0.5 font-bold";
  return (
    <WithStatus
      alerts={alerts}
      fallback={
        <span className={`${tag} bg-gm-surface-panel text-gm-heading`}>
          {CHECKING_ALERTS}
        </span>
      }
      green={green}
    >
      {(result, outlook) => (
        <span
          className={`${tag} ${WARNING_LEVEL_SURFACE[alertsDisplayLevel(result, outlook)]}`}
        >
          {alertsSummary(result, outlook)}
        </span>
      )}
    </WithStatus>
  );
}

/** One section: what it is, what is happening in it now, and its pages inside. */
function SectionRow({
  alerts,
  current,
  green,
  now,
  onClose,
  row,
  section,
}: {
  alerts?: AlertsSource;
  /** The visitor is in this section. */
  current: boolean;
  green?: GreenSource;
  now: MenuNow | null;
  onClose: () => void;
  row: number;
  section: NavSection;
}) {
  const id = useId();
  const Icon = sectionIcon(section.href) ?? InfoIcon;
  const isAlerts = section.href === "/alerts" && alerts && green;
  return (
    <Accordion.Item
      className="gm-menu-row border-gm-border border-b max-sm:last:border-b-0"
      style={rowStyle(row)}
      value={section.label}
    >
      <Accordion.Header className="flex">
        <Accordion.Trigger
          // The status of alerts is part of the name; other lines only add to it.
          aria-describedby={isAlerts ? undefined : `${id}-line`}
          aria-labelledby={isAlerts ? `${id}-name ${id}-line` : `${id}-name`}
          className="group focus-visible:ring-gm-blue-ink flex min-h-[clamp(4rem,calc((100dvh-17rem)/7),6rem)] w-full items-center gap-3 rounded-lg py-2 text-left outline-none focus-visible:ring-2 sm:min-h-16"
        >
          <span
            className={`flex size-10 shrink-0 items-center justify-center rounded-lg transition-[background-color,color,scale] duration-150 group-active:scale-95 motion-reduce:transition-none ${
              current
                ? "bg-gm-navy text-gm-icon-sun"
                : "bg-gm-surface-panel text-gm-blue-ink group-data-panel-open:bg-gm-navy group-data-panel-open:text-gm-icon-sun"
            }`}
          >
            <Icon aria-hidden="true" className="gm-menu-icon size-5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col items-start">
            <span
              className="font-gm-heading text-gm-heading text-nav leading-nav font-bold"
              id={`${id}-name`}
            >
              {section.label}
            </span>
            <span
              className={`text-body-sm leading-body-sm text-gm-text-secondary max-w-full font-sans font-normal ${isAlerts ? "pb-0.5" : "truncate"}`}
              id={`${id}-line`}
            >
              {isAlerts ? (
                <AlertsLine alerts={alerts} green={green} />
              ) : (
                (liveLine(section.href, now) ?? section.brief)
              )}
            </span>
          </span>
          {/* Base UI marks the open state with data-panel-open. */}
          <ChevronDownIcon
            aria-hidden="true"
            className="text-gm-text-secondary size-5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-180 motion-reduce:transition-none"
          />
        </Accordion.Trigger>
      </Accordion.Header>
      <Accordion.Panel
        className="ease-ui-out overflow-hidden transition-[height] duration-150 motion-reduce:transition-none"
        style={{ height: "var(--accordion-panel-height, 0)" }}
      >
        <div className="flex flex-col gap-3 pt-0.5 pb-4">
          <a
            className="text-body leading-body text-gm-blue-ink flex min-h-11 w-fit items-center gap-1.5 font-bold hover:underline"
            href={section.href}
            onClick={onClose}
          >
            All {section.label.toLowerCase()}
            <ArrowRightIcon aria-hidden="true" className="size-4" />
          </a>
          {section.groups.map((group, index) => (
            <div
              className="gm-menu-group"
              key={group.heading}
              style={rowStyle(index)}
            >
              <p className="text-body-sm leading-body-sm text-gm-text-secondary pb-1.5 font-semibold">
                {group.heading}
              </p>
              <ul className="grid grid-cols-2 gap-1.5">
                {group.links.map((link) => (
                  <li key={link.href}>
                    <a
                      className="bg-gm-surface-panel text-gm-heading text-body leading-body focus-visible:ring-gm-blue-ink flex h-full min-h-11 items-center rounded-lg px-3 py-1.5 font-semibold outline-none hover:underline focus-visible:ring-2"
                      href={link.href}
                      onClick={onClose}
                    >
                      {link.name}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Accordion.Panel>
    </Accordion.Item>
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

  const pathname = usePathname() ?? "";
  const sheetRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<MenuNow | null>(null);

  // The live lines are read when the menu opens, so no page waits for them.
  // Without an answer each section keeps its plain line.
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    fetch("/api/menu-now", { signal: stop.signal })
      .then(async (response) => {
        // A failed answer clears the line: an old reading is not "now".
        setNow(response.ok ? ((await response.json()) as MenuNow) : null);
      })
      .catch(() => {
        if (!stop.signal.aborted) setNow(null);
      });
    return () => stop.abort();
  }, [open]);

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
      className="gm-menu-sheet bg-background text-gm-text-primary fixed inset-x-0 bottom-0 z-30 flex flex-col"
      data-resumed={resumed ? "" : undefined}
      data-state={open ? "open" : "closed"}
      id="site-menu"
      ref={sheetRef}
      role="dialog"
      style={{ top }}
    >
      {/* Where most visitors go: one tap, no section to open. */}
      <div className="from-gm-navy to-gm-navy-panel text-gm-text-inverse grid shrink-0 grid-cols-4 gap-2 bg-linear-to-b px-4 py-3 sm:px-6">
        {QUICK_LINKS.map(({ href, label, Icon }, row) => (
          <a
            className="gm-menu-row ui-press bg-gm-text-inverse/10 active:bg-gm-text-inverse/25 text-body-sm leading-body-sm hover:bg-gm-text-inverse/20 focus-visible:ring-gm-accent flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-1 text-center font-semibold outline-none focus-visible:ring-2"
            href={href}
            key={href}
            onClick={onClose}
            style={rowStyle(row / 2)}
          >
            <Icon aria-hidden="true" className="text-gm-icon-sun size-5" />
            {label}
          </a>
        ))}
      </div>

      <nav
        aria-label="Site sections"
        className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6"
      >
        <Accordion.Root className="sm:grid sm:grid-cols-2 sm:items-start sm:gap-x-8">
          {PUBLIC_NAV_SECTIONS.map((section, row) => (
            <SectionRow
              alerts={alerts}
              current={
                pathname === section.href ||
                pathname.startsWith(`${section.href}/`)
              }
              green={green}
              key={section.label}
              now={now}
              onClose={onClose}
              row={row}
              section={section}
            />
          ))}
        </Accordion.Root>
      </nav>

      {/* One block under the list: where else to find us, then the two actions. */}
      <div className="border-gm-border bg-gm-surface flex shrink-0 flex-col gap-2 border-t px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2">
          <p className="text-body leading-body text-gm-heading mr-auto font-semibold">
            Follow us
          </p>
          {SOCIAL.map(({ href, icon, label }) => (
            <a
              aria-label={`GMS on ${label}`}
              className="bg-background border-gm-border text-gm-blue-ink hover:bg-gm-navy hover:text-gm-accent focus-visible:ring-gm-blue-ink flex size-11 items-center justify-center rounded-full border transition-[background-color,color,scale] duration-150 outline-none focus-visible:ring-2 active:scale-95 motion-reduce:transition-none"
              href={href}
              key={label}
              rel="noopener noreferrer"
              target="_blank"
            >
              <BrandIcon path={icon} />
            </a>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <a
            className="ui-press bg-gm-icon-sun text-gm-navy text-body leading-body focus-visible:ring-gm-blue-ink flex min-h-11 items-center justify-center gap-2 rounded-md font-bold outline-none focus-visible:ring-2"
            href="/alerts/get-alerts"
            onClick={onClose}
          >
            <BellIcon aria-hidden="true" className="size-4" />
            Get alerts
          </a>
          <a
            className="ui-press border-gm-border bg-background text-gm-heading text-body leading-body focus-visible:ring-gm-blue-ink flex min-h-11 items-center justify-center gap-2 rounded-md border font-bold outline-none hover:underline focus-visible:ring-2"
            href="/about/contact"
            onClick={onClose}
          >
            <PhoneIcon aria-hidden="true" className="size-4" />
            Contact us
          </a>
        </div>
      </div>
    </div>
  );
}
