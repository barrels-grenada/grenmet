import { configForOrigin } from "./analytics-policy.js";
import {
  CONSENT_LOCAL_KEY,
  consentCookie,
  resolveConsent,
  serializeLocalConsent,
  signalsDecline,
} from "./consent.js";
import {
  captureGoogleEvent,
  startGoogleAnalytics,
  stopGoogleAnalytics,
} from "./google-analytics.js";

const config = configForOrigin("barrels", location.origin);
const settings = document.getElementById("analytics-settings");
const open = document.getElementById("analytics-open");
const description = document.getElementById("analytics-description");
const accept = document.getElementById("analytics-accept");
let active = false;

// The one Barrels choice (#2703): the shared `barrels_consent` cookie on
// .barrels.gd, with this site's local key as a fallback. The rules are the
// shared packages/ui `consent.ts`, built into `consent.js`.
function readSavedConsent(now = Date.now()) {
  let local = null;
  try {
    local = localStorage.getItem(CONSENT_LOCAL_KEY);
  } catch {
    /* Storage blocked: the cookie alone decides. */
  }
  return (
    resolveConsent(
      { cookies: document.cookie, hostname: location.hostname, local },
      now
    )?.choice ?? null
  );
}
// Global Privacy Control and Do Not Track in every form the shared rules
// know (not only "1"): a signal always reads as Decline.
function browserOptOut() {
  return signalsDecline({
    doNotTrack: navigator.doNotTrack,
    globalPrivacyControl: navigator.globalPrivacyControl,
    msDoNotTrack: navigator.msDoNotTrack,
    windowDoNotTrack: window.doNotTrack,
  });
}
function readConsent() {
  return browserOptOut() ? "declined" : readSavedConsent();
}
function writeCookie(value) {
  // biome-ignore lint/suspicious/noDocumentCookie: the shared choice and the withdrawal cleanup are the only cookies this site writes.
  document.cookie = value;
}

function show(card) {
  settings.hidden = !card;
  // The footer link is there whenever the prompt can be asked.
  open.hidden = false;
}

function sync() {
  // Nothing optional runs here, so there is nothing to ask about.
  if (!(config?.ga4 && settings)) return;
  accept.disabled = browserOptOut();
  const consent = readConsent();
  description.hidden = !browserOptOut();
  description.textContent = "Your browser has turned optional analytics off.";
  if (readSavedConsent() === null) show(true);
  else if (settings.hidden) show(false);
  if (consent === "accepted" && !active) {
    startGoogleAnalytics(config);
    captureGoogleEvent(config, "page_viewed", { section: "home" });
    active = true;
  } else if (consent !== "accepted") {
    stopGoogleAnalytics(config.ga4);
    active = false;
    for (const cookie of document.cookie.split(";")) {
      const name = cookie.trim().split("=")[0];
      if (name.startsWith("_ga")) {
        writeCookie(`${name}=; Max-Age=0; Path=/`);
      }
    }
  }
}
function choose(value) {
  // A browser signal decides on its own; nothing is stored for it.
  if (!browserOptOut()) {
    const now = Date.now();
    const record = { choice: value, decidedAt: now };
    writeCookie(consentCookie(record, location, now));
    try {
      localStorage.setItem(CONSENT_LOCAL_KEY, serializeLocalConsent(record));
    } catch {
      /* The cookie still holds the choice. */
    }
  }
  sync();
  show(false);
}
open.addEventListener("click", () => show(true));
accept.addEventListener("click", () =>
  choose(browserOptOut() ? "declined" : "accepted")
);
document
  .getElementById("analytics-decline")
  .addEventListener("click", () => choose("declined"));
// From store.mjs. Counted only for a person who accepted.
window.addEventListener("barrels:search-empty", () => {
  if (active) captureGoogleEvent(config, "search_found_nothing", {});
});
window.addEventListener("storage", sync);
window.addEventListener("focus", sync);
window.setInterval(sync, 60_000);
sync();
