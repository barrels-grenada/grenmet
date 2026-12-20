/**
 * Browser side of the Barrels privacy choice (#2703): reads and writes the
 * shared cookie and this site's local key. The rules live in `consent.ts`.
 * Every failure (storage blocked, cookies off) leaves optional collection off.
 */
import { writeBrowserCookie } from "./browser-cookie";
import type { ConsentChoice, ConsentPurpose, ConsentRecord } from "./consent";
import {
  CONSENT_LOCAL_KEY,
  CONSENT_MAX_AGE_MS,
  consentCookie,
  effectiveConsent,
  purposeAllowed,
  resolveConsent,
  serializeLocalConsent,
  signalsDecline,
} from "./consent";

/** Fired on this window after a choice is saved here. */
export const CONSENT_CHANGED_EVENT = "barrels:consent-changed";
/** Fired by `PrivacyChoicesButton`; the prompt reopens on it. */
export const OPEN_PRIVACY_CHOICES_EVENT = "barrels:privacy-choices";

/** True when the browser sends Global Privacy Control or Do Not Track. */
export function browserOptOut(): boolean {
  const nav = navigator as Navigator & {
    globalPrivacyControl?: boolean;
    msDoNotTrack?: string | null;
  };
  return signalsDecline({
    doNotTrack: nav.doNotTrack,
    globalPrivacyControl: nav.globalPrivacyControl,
    msDoNotTrack: nav.msDoNotTrack,
    windowDoNotTrack:
      typeof window === "undefined"
        ? null
        : (window as Window & { doNotTrack?: string | null }).doNotTrack,
  });
}

/**
 * A Decline made on this page, kept in memory for the page's life. Storage
 * can refuse the write (cookies blocked, storage full or disabled); the
 * person's Decline must hold all the same, so collection stops at once. An
 * Accept is never kept this way: one that cannot be stored does not count.
 */
let declinedHere: ConsentRecord | null = null;

/** Forgets the in-memory Decline. For tests, which share one module. */
export function forgetDeclineInMemory(): void {
  declinedHere = null;
}

function readLocal(): string | null {
  try {
    return localStorage.getItem(CONSENT_LOCAL_KEY);
  } catch {
    return null;
  }
}

/** The explicit choice in force, separate from the browser's own signal. */
export function readSavedConsent(now = Date.now()): ConsentChoice | null {
  // Outside a page (server render, node tests) only the local key can exist.
  const page = typeof document !== "undefined";
  const stored = resolveConsent(
    {
      cookies: page ? document.cookie : "",
      hostname: page ? location.hostname : "",
      local: readLocal(),
    },
    now
  );
  // A Decline made here stands for its six months unless a later choice was
  // stored after it.
  if (
    declinedHere &&
    now < declinedHere.decidedAt + CONSENT_MAX_AGE_MS &&
    !(stored && stored.decidedAt > declinedHere.decidedAt)
  )
    return "declined";
  return stored?.choice ?? null;
}

/**
 * What applies before anyone chooses, from the visitor's country (set by
 * `ConsentPrompt`). Never stored: it is not a choice, only a starting point.
 */
let regionDefault: ConsentChoice | null = null;

/** Sets the starting point and tells listeners, so collection can start. */
export function setRegionDefault(choice: ConsentChoice | null): void {
  if (regionDefault === choice) return;
  regionDefault = choice;
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(CONSENT_CHANGED_EVENT));
}

/** What collection must obey: the saved choice, else the region default; a browser signal always reads as Decline. */
export function readConsent(now = Date.now()): ConsentChoice | null {
  return effectiveConsent(
    readSavedConsent(now) ?? regionDefault,
    browserOptOut()
  );
}

/** True when GA4 cookies and identified linking may run. The one function every app reads. */
export function analyticsAllowed(): boolean {
  return purposeAllowed("analytics", readConsent());
}

/** True when marketing or personalisation may run. */
export function consentAllows(purpose: ConsentPurpose): boolean {
  return purposeAllowed(purpose, readConsent());
}

export interface SaveConsentOptions {
  /**
   * False on a site that must set no cookie of its own (Elections): the
   * choice is kept in this site's local key only.
   */
  readonly cookie?: boolean;
}

/**
 * Saves the choice for every Barrels site (cookie) and for this site (local
 * key), then tells this window, so listeners stop or start collection at
 * once. Returns the choice now in force. A Decline holds for this page even
 * when neither write succeeds. With a browser signal nothing is stored: the
 * signal already decides, and a record written for the person would outlive
 * the signal they can switch off.
 */
export function saveConsent(
  choice: ConsentChoice,
  now = Date.now(),
  options: SaveConsentOptions = {}
): ConsentChoice {
  if (browserOptOut()) {
    // Listeners still hear about it: nothing optional may keep running.
    window.dispatchEvent(new Event(CONSENT_CHANGED_EVENT));
    return "declined";
  }
  const record: ConsentRecord = { choice, decidedAt: now };
  declinedHere = choice === "declined" ? record : null;
  try {
    if (options.cookie !== false)
      writeBrowserCookie(consentCookie(record, location, now));
  } catch {
    /* Cookies unavailable: the local key still holds the choice. */
  }
  try {
    localStorage.setItem(CONSENT_LOCAL_KEY, serializeLocalConsent(record));
  } catch {
    /* Storage unavailable: the cookie still holds the choice. */
  }
  window.dispatchEvent(new Event(CONSENT_CHANGED_EVENT));
  return record.choice;
}

/**
 * Calls `listener` when the choice may have changed: saved in this window, in
 * another tab (the local key), or on another Barrels site (seen on focus).
 */
export function onConsentChange(listener: () => void): () => void {
  window.addEventListener(CONSENT_CHANGED_EVENT, listener);
  window.addEventListener("storage", listener);
  window.addEventListener("focus", listener);
  return () => {
    window.removeEventListener(CONSENT_CHANGED_EVENT, listener);
    window.removeEventListener("storage", listener);
    window.removeEventListener("focus", listener);
  };
}
