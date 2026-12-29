"use client";

import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
} from "@barrelsgd/ui/components/ui/sheet";
import type { RefObject } from "react";
import { NavLink } from "@/components/nav-link";
import { MAIN_LINKS, NAV_GROUPS } from "@/lib/nav";

/** The airport switchboard, the same number the footer shows. */
const PHONE_TEL = "+14734444555";
const PHONE_DISPLAY = "+1 473 444 4555";
const FLIGHTS = { label: "Flight information", href: "/flights" };

/**
 * The whole site on one green sign: what most people come for in large letters,
 * then every page by subject. Loaded on demand by `SiteMenu`.
 */
export function SiteMenuSheet({
  open,
  onOpenChange,
  returnFocusRef,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Focus goes back to the menu button on close (the trigger is outside the Sheet). */
  readonly returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const close = () => onOpenChange(false);
  const [departures, arrivals, ...rest] = MAIN_LINKS;
  const first = [departures, arrivals, FLIGHTS, ...rest].filter(
    (link) => link !== undefined
  );

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="bg-gaa-green block h-dvh overflow-y-auto border-0 text-[17px] text-white data-[side=top]:h-dvh"
        finalFocus={returnFocusRef}
        showCloseButton={false}
        side="top"
      >
        <div className="on-dark mx-auto max-w-[80rem] px-5 pb-16">
          <div className="bg-gaa-green sticky top-0 flex h-16 items-center justify-between lg:h-[4.5rem]">
            <SheetTitle className="font-display text-xl font-extrabold text-white">
              Menu
            </SheetTitle>
            <SheetClose className="text-gaa-ink hover:bg-gaa-yellow inline-flex min-h-[2.875rem] cursor-pointer items-center rounded-lg bg-white px-5 pt-0.5 font-extrabold">
              Close
            </SheetClose>
          </div>
          <nav
            aria-label="Site menu"
            className="gap-x-16 lg:grid lg:grid-cols-[2fr_3fr]"
          >
            <ul>
              {first.map((link) => (
                <li className="border-b-2 border-white/25" key={link.href}>
                  <NavLink
                    className="hover:text-gaa-yellow flex min-h-[3.75rem] items-center pt-1 text-3xl leading-none font-extrabold tracking-tight"
                    data-analytics-event="navigation_category_selected"
                    href={link.href}
                    onClick={close}
                  >
                    {link.label}
                  </NavLink>
                </li>
              ))}
            </ul>
            <div className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:mt-4">
              {NAV_GROUPS.map((group) => (
                <div key={group.label}>
                  <NavLink
                    className="flex min-h-11 items-center text-xl font-extrabold underline-offset-4 hover:underline"
                    data-analytics-event="navigation_category_selected"
                    href={group.href}
                    onClick={close}
                  >
                    {group.label}
                  </NavLink>
                  <ul>
                    {group.links.map((link) => (
                      <li key={link.href}>
                        <NavLink
                          className="flex min-h-11 items-center underline-offset-4 hover:underline"
                          data-analytics-event="navigation_category_selected"
                          href={link.href}
                          onClick={close}
                        >
                          {link.label}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </nav>
          <a
            className="bg-gaa-yellow text-gaa-ink hover:bg-gaa-yellow-soft mt-10 inline-flex min-h-13 items-center rounded-lg px-6 pt-0.5 font-extrabold"
            href={`tel:${PHONE_TEL}`}
            onClick={close}
          >
            Call {PHONE_DISPLAY}
          </a>
        </div>
      </SheetContent>
    </Sheet>
  );
}
