"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ConsentChoice } from "../lib/consent";
import {
  browserOptOut,
  OPEN_PRIVACY_CHOICES_EVENT,
  onConsentChange,
  readSavedConsent,
  saveConsent,
  setRegionDefault,
} from "../lib/consent-store";
import { Button } from "./ui/button";

/** The one line every Barrels app asks with (#2703). */
export const CONSENT_COPY =
  "We use analytics to see what works and improve Barrels.";
/** With no interaction the prompt waits this long, so the page is usable first. */
export const ASK_AFTER_MS = 4000;
/** After the first tap, key or scroll it waits this long, so it never lands under a finger. */
export const ASK_AFTER_INTERACTION_MS = 600;

const INTERACTIONS = ["pointerdown", "keydown", "scroll"] as const;

/**
 * A link-style button that reopens the privacy choices. Every app puts it in
 * its footer; there is no floating button, which covered content on phones
 * (owner, 29 Oct 2026).
 */
export function PrivacyChoicesButton({
  children = "Privacy choices",
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      className={className}
      onClick={() =>
        window.dispatchEvent(new Event(OPEN_PRIVACY_CHOICES_EVENT))
      }
      type="button"
    >
      {children}
    </button>
  );
}

/** Gives focus back to the control that reopened the prompt, if it is still there. */
function restoreFocus(opener: { current: Element | null }) {
  const from = opener.current;
  opener.current = null;
  if (from instanceof HTMLElement && from.isConnected) from.focus();
}

function status(
  choice: ConsentChoice | null,
  optedOut: boolean,
  regionDefault: ConsentChoice | null
): string {
  if (optedOut)
    return "Your browser asks sites not to track you, so analytics stays off.";
  if (choice === "accepted") return "You accepted analytics.";
  if (choice === "declined") return "You declined analytics.";
  if (regionDefault === "accepted") return "Analytics is on until you decline.";
  if (regionDefault === "declined") return "Analytics is off until you accept.";
  return "";
}

/**
 * The one Barrels privacy prompt: one line, Accept and Decline at the same
 * size, a Details link. Not a dialog: it never takes focus on its own, never
 * blocks the page and has no second layer. It asks once (see `consent.ts` for
 * how long a choice lasts and where it applies) and reopens from
 * `PrivacyChoicesButton`. It needs no analytics key and starts no collection
 * itself; collectors read the choice with `readConsent`. With a browser
 * signal (Global Privacy Control, Do Not Track) it does not ask and stores
 * nothing; reopened, it says why Accept is off.
 */
export function ConsentPrompt({
  localOnly = false,
  privacyHref,
  regionDefault = null,
}: {
  /**
   * What applies before the person chooses: "accepted" outside the EU and UK,
   * "declined" inside (`defaultConsentForCountry` of the `CF-IPCountry`
   * header, read on the server). The popup still asks everyone.
   */
  regionDefault?: ConsentChoice | null;
  /**
   * True on a site that must set no cookie of its own: the choice is written
   * to this site's local key only. A choice made on another Barrels site is
   * still read.
   */
  localOnly?: boolean;
  privacyHref?: string;
}) {
  const [view, setView] = useState<"closed" | "asking" | "reopened">("closed");
  const [choice, setChoice] = useState<ConsentChoice | null>(null);
  const [optedOut, setOptedOut] = useState(false);
  const region = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const cancelAsk = useRef<() => void>(null);

  useEffect(() => {
    setRegionDefault(regionDefault);
  }, [regionDefault]);

  useEffect(() => {
    const node = region.current;
    if (view === "closed" || !node) return;
    const phone = window.matchMedia?.("(max-width: 639px)");
    const root = document.documentElement;
    const { style } = root;
    const bottom = "scroll-padding-bottom";
    const original = style.getPropertyValue(bottom);
    const priority = style.getPropertyPriority(bottom);
    const body = document.body.style;
    const bodyPadding = body.paddingBottom;
    const base = Number.parseFloat(bodyPadding) || 0;
    const restore = () => style.setProperty(bottom, original, priority);
    const reserve = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      // Read the page's own clearance again because it can change at a breakpoint.
      restore();
      const existing = getComputedStyle(root).scrollPaddingBottom;
      const pagePadding = existing && existing !== "auto" ? existing : "0px";
      style.setProperty(
        bottom,
        `max(${pagePadding}, ${height}px, var(--admin-tab-bar-clearance, 0px))`,
        priority
      );
      body.paddingBottom =
        phone?.matches === false ? bodyPadding : `${base + height}px`;
    };
    reserve();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(reserve);
    observer?.observe(node);
    window.addEventListener("resize", reserve);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", reserve);
      restore();
      body.paddingBottom = bodyPadding;
    };
  }, [view]);

  // Ask once, after the first interaction or a few seconds. A saved choice or
  // a browser signal (which counts as Decline) means there is nothing to ask.
  useEffect(() => {
    if (readSavedConsent() !== null || browserOptOut()) return;
    const ask = () => {
      stopListening();
      if (readSavedConsent() === null)
        setView((current) => (current === "closed" ? "asking" : current));
    };
    let timer = window.setTimeout(ask, ASK_AFTER_MS);
    const soon = () => {
      stopListening();
      window.clearTimeout(timer);
      timer = window.setTimeout(ask, ASK_AFTER_INTERACTION_MS);
    };
    function stopListening() {
      for (const name of INTERACTIONS) window.removeEventListener(name, soon);
    }
    for (const name of INTERACTIONS)
      window.addEventListener(name, soon, { passive: true });
    const cancel = () => {
      stopListening();
      window.clearTimeout(timer);
    };
    cancelAsk.current = cancel;
    return cancel;
  }, []);

  // A choice made in another tab or on another Barrels site answers the question.
  useEffect(
    () =>
      onConsentChange(() => {
        if (readSavedConsent() !== null)
          setView((current) => (current === "asking" ? "closed" : current));
      }),
    []
  );

  useEffect(() => {
    const reopen = () => {
      // The person has seen the question: it does not also arrive on a timer.
      cancelAsk.current?.();
      opener.current = document.activeElement;
      setChoice(readSavedConsent());
      setOptedOut(browserOptOut());
      setView("reopened");
    };
    window.addEventListener(OPEN_PRIVACY_CHOICES_EVENT, reopen);
    return () => window.removeEventListener(OPEN_PRIVACY_CHOICES_EVENT, reopen);
  }, []);

  // Reopening is the person's own action, so focus follows it.
  useEffect(() => {
    if (view === "reopened") region.current?.focus();
  }, [view]);

  // Escape closes it from inside, without a choice; it is never a focus trap.
  useEffect(() => {
    if (view === "closed") return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !region.current?.contains(document.activeElement)
      )
        return;
      setView("closed");
      restoreFocus(opener);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view]);

  function close() {
    setView("closed");
    restoreFocus(opener);
  }

  function choose(value: ConsentChoice) {
    // Saving tells every listener at once, so a Decline stops collection
    // here and now, whether or not the browser let the choice be stored.
    saveConsent(value, Date.now(), { cookie: !localOnly });
    close();
  }

  if (view === "closed") return null;
  const note =
    view === "reopened" ? status(choice, optedOut, regionDefault) : "";
  // Portalled to the body: a transformed ancestor would trap `fixed`.
  return createPortal(
    <section
      aria-label="Privacy choices"
      className="border-border bg-background text-foreground fixed inset-x-0 bottom-0 z-50 border-t pb-[env(safe-area-inset-bottom)] transition-[translate,opacity] duration-300 motion-reduce:transition-none starting:translate-y-full starting:opacity-0"
      data-slot="consent-prompt"
      ref={region}
      tabIndex={-1}
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:gap-6">
        <div className="text-sm sm:flex-1">
          <p>
            {CONSENT_COPY}
            {privacyHref ? (
              <>
                {" "}
                {/* 44 px tall hit area; the negative margin keeps the line where it was. */}
                <a
                  className="-my-3 inline-block py-3 underline underline-offset-4"
                  href={privacyHref}
                >
                  Details
                </a>
              </>
            ) : null}
          </p>
          {note ? <p className="text-muted-foreground">{note}</p> : null}
        </div>
        {/* Same component, variant and size, side by side: neither choice is
            easier than the other. */}
        <div className="grid grid-cols-2 gap-2 sm:w-72 sm:shrink-0">
          <Button
            disabled={optedOut}
            onClick={() => choose("accepted")}
            size="touch"
          >
            Accept
          </Button>
          <Button onClick={() => choose("declined")} size="touch">
            Decline
          </Button>
        </div>
        {view === "reopened" ? (
          <button
            className="min-h-11 text-sm underline underline-offset-4 sm:shrink-0"
            onClick={close}
            type="button"
          >
            Close
          </button>
        ) : null}
      </div>
    </section>,
    document.body
  );
}
