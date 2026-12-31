"use client";

import { Logo } from "@barrelsgd/gms/components/logo";
import { useMenuFocus } from "@barrelsgd/ui/hooks/use-menu-focus";
import { AnchorIcon, BellIcon, PlaneIcon } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { DesktopNav } from "@/components/desktop-nav";
import { NavDrawer } from "@/components/nav-drawer";
import { SiteSearch } from "@/components/site-search";
import { ThemeToggle } from "@/components/theme-toggle";
import { WarningRibbon } from "@/components/warning-ribbon";
import {
  CheckingStatusPill,
  WarningStatusPill,
} from "@/components/warning-status-pill";
import type { AlertsSource, GreenSource } from "@/components/with-alerts";
import { WithAlerts, WithStatus } from "@/components/with-alerts";
import { cn } from "@/lib/utils";

interface HeaderProps {
  /** The warning feed; a promise streams in without holding up the page. */
  alerts: AlertsSource;
  /** The GMS outlook's Green counts, read separately so warnings never wait on it. */
  green: GreenSource;
}

const UTILITY_LINKS = [
  { href: "/services/aviation", label: "For pilots", Icon: PlaneIcon },
  { href: "/marine/forecast", label: "For mariners", Icon: AnchorIcon },
  { href: "/alerts/get-alerts", label: "Get alerts", Icon: BellIcon },
] as const;

/**
 * Bold sky masthead: warning ribbon (only when there is something to say),
 * a navy utility bar and main bar, the mega menu, and on mobile the drawer.
 */
export function Header({ alerts, green }: HeaderProps) {
  const [navOpen, setNavOpen] = useState(false);
  const [menuTop, setMenuTop] = useState(0);
  const headerRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  useMenuFocus({
    buttonRef: menuButtonRef,
    onHidden: () => setNavOpen(false),
    open: navOpen,
    panelId: "site-menu",
  });

  /** The menu opens under the header, so the logo and the button never move. */
  function toggleNav() {
    if (!navOpen && headerRef.current)
      setMenuTop(headerRef.current.getBoundingClientRect().bottom);
    setNavOpen((open) => !open);
  }

  return (
    <>
      {/* No ribbon while checking: it only appears for a warning or an
          outage, and saying either before the feed answers would be wrong. */}
      <WithAlerts alerts={alerts} fallback={null}>
        {(result) => <WarningRibbon alerts={result} />}
      </WithAlerts>
      <header
        // One quiet line, so the bar and the sky below read as two things. It scrolls
        // away while the notice of `KeepCurrent` stands at the top.
        className="bg-gm-navy text-gm-text-inverse border-gm-text-inverse/25 sticky top-0 z-40 border-b [body:has(#stopped-updating)_&]:static"
        ref={headerRef}
      >
        <div className="border-gm-text-inverse/15 hidden border-b lg:block">
          <div className="ui-column text-body-sm text-gm-text-inverse/80 leading-body-sm flex min-h-9 items-center gap-5">
            <span className="mr-auto">
              Official weather service for Grenada, Carriacou and Petite
              Martinique
            </span>
            {/* 1024–1279px: the main bar has no room for the pill, so the
                status sits here instead — it is never hidden. */}
            <WithStatus
              alerts={alerts}
              fallback={
                <CheckingStatusPill className="flex h-11 lg:min-w-44 xl:hidden" />
              }
              green={green}
            >
              {(result, outlook) => (
                <WarningStatusPill
                  alerts={result}
                  className="flex h-11 lg:min-w-44 xl:hidden"
                  green={outlook}
                  wordsFrom="lg"
                />
              )}
            </WithStatus>
            {UTILITY_LINKS.map(({ href, label, Icon }) => (
              <Link
                className="hover:text-gm-text-inverse flex min-h-9 items-center gap-1.5 hover:underline"
                href={href}
                key={href}
              >
                <Icon aria-hidden="true" className="size-4" />
                {label}
              </Link>
            ))}
          </div>
        </div>

        <div className="ui-column flex h-16 items-center gap-2 sm:gap-4">
          {/* The full logo at every width: the mark alone is not known well
              enough yet to stand for the service (owner, 23 Dec 2026). While
              the menu is open below 1024px, the name makes way for the word
              "Menu", so the bar itself says where you are. The `dark` scope
              picks the white lettering on navy. */}
          <Link
            aria-label="Grenada Meteorological Service — home"
            className="dark relative shrink-0"
            href="/"
          >
            <Logo
              className={cn(
                "ease-ui-out xs:h-7 phone:h-9 h-6 w-auto transition-[clip-path] duration-200 motion-reduce:transition-none lg:h-8",
                navOpen
                  ? "[clip-path:inset(0_76%_0_0)] lg:[clip-path:none]"
                  : "[clip-path:inset(0)]"
              )}
              priority
            />
            <span
              aria-hidden="true"
              className={cn(
                "font-gm-heading text-heading-sm leading-heading-sm ease-ui-out absolute top-1/2 left-[30%] -translate-y-1/2 font-bold transition duration-200 motion-reduce:transition-none lg:hidden",
                navOpen ? "opacity-100" : "-translate-x-3 opacity-0"
              )}
            >
              Menu
            </span>
          </Link>

          <div className="flex min-w-0 flex-1 justify-center">
            <DesktopNav alerts={alerts} anchor={headerRef} green={green} />
          </div>

          <div className="xs:gap-1 flex shrink-0 items-center">
            <SiteSearch />
            {/* The narrowest folded phones keep the alerts and the menu. */}
            <span className="max-2xs:hidden contents">
              <ThemeToggle />
            </span>
            <WithStatus
              alerts={alerts}
              fallback={
                <CheckingStatusPill className="flex lg:hidden xl:flex xl:min-w-44" />
              }
              green={green}
            >
              {(result, outlook) => (
                <WarningStatusPill
                  alerts={result}
                  className="flex lg:hidden xl:flex xl:min-w-44"
                  green={outlook}
                  wordsFrom="xl"
                />
              )}
            </WithStatus>
            <button
              aria-controls="site-menu"
              aria-expanded={navOpen}
              aria-label={navOpen ? "Close navigation" : "Open navigation"}
              className="hover:bg-gm-text-inverse/10 focus-visible:ring-gm-accent flex size-11 items-center justify-center rounded-md outline-none focus-visible:ring-2 lg:hidden"
              onClick={toggleNav}
              ref={menuButtonRef}
              type="button"
            >
              {/* Three bars that fold into an X. */}
              <span aria-hidden="true" className="relative block h-3.5 w-6">
                {["top-0", "top-1.5", "top-3"].map((position, bar) => (
                  <span
                    className={cn(
                      "ease-ui-out absolute left-0 h-0.5 w-6 rounded-full bg-current transition duration-200 motion-reduce:transition-none",
                      position,
                      navOpen && bar === 0 && "translate-y-1.5 rotate-45",
                      navOpen && bar === 1 && "scale-x-0 opacity-0",
                      navOpen && bar === 2 && "-translate-y-1.5 -rotate-45"
                    )}
                    key={position}
                  />
                ))}
              </span>
            </button>
          </div>
        </div>
      </header>

      <NavDrawer
        alerts={alerts}
        green={green}
        onClose={() => {
          setNavOpen(false);
          // Closing returns the keyboard to the button that opened the menu.
          menuButtonRef.current?.focus();
        }}
        open={navOpen}
        top={menuTop}
      />
    </>
  );
}
