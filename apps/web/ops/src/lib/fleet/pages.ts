/** What the shared guards need to know about the vehicle and key pages (#1873). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const FLEET_PAGE = new RegExp(
  `^/${SLUG}/(?:keys(?:/${ID})?|vehicles/${ID}(?:/(?:check|edit))?)$`,
  "u"
);

const VEHICLE_STEP = new RegExp(
  `^vehicles/(${ID})/(check|block|release|fault|repair|order|edit|retire)$`,
  "u"
);

/** What a member does with their own keys, on the page of all keys. */
const OWN_KEY_STEP = new RegExp(
  `^keys/${ID}/(?:accept|decline|offer|withdraw)$`,
  "u"
);
const KEY_STEP = new RegExp(
  `^keys/(${ID})/(?:edit|found|hand-over|lost|retire|sign-out|take-back)$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function fleetFormPage(org: string, route: string): string | null {
  if (route === "vehicles") return `/${org}/vehicles/new`;
  if (route === "keys") return `/${org}/keys/new`;
  if (OWN_KEY_STEP.test(route)) return `/${org}/keys`;
  const [, key] = KEY_STEP.exec(route) ?? [];
  if (key) return `/${org}/keys/${key}`;
  const [, id, step] = VEHICLE_STEP.exec(route) ?? [];
  if (!id) return null;
  const page = `/${org}/vehicles/${id}`;
  return step === "check" || step === "edit" ? `${page}/${step}` : page;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const FLEET_SUBJECT = {
  "key-accept": "You have the key now.",
  "key-decline": "You declined the key.",
  "key-edit": "The key is changed.",
  "key-found": "The key is back in storage.",
  "key-hand-over": "The key is handed over.",
  "key-lost": "The key is reported lost.",
  "key-new": "The key is added.",
  "key-offer": "The key is offered. It stays yours until it is accepted.",
  "key-retire": "The key is retired.",
  "key-sign-out": "The key is signed out.",
  "key-take-back": "The key is back in storage.",
  "key-withdraw": "The offer is taken back. You still have the key.",
  "vehicle-block": "The vehicle is blocked.",
  "vehicle-check": "The check is saved.",
  "vehicle-fault": "The fault is reported.",
  "vehicle-edit": "The details are saved.",
  "vehicle-new": "The vehicle is added.",
  "vehicle-order": "The work order is asked for.",
  "vehicle-repair": "The repair is saved.",
  "vehicle-retire": "The vehicle is retired.",
  "vehicle-release": "The vehicle is released. Check it before the next drive.",
} as const;

/** Forms with a text field, which the redirect after a plain post empties. */
export const FLEET_TYPED = [
  "key-edit",
  "key-hand-over",
  "key-lost",
  "key-new",
  "key-retire",
  "key-sign-out",
  "vehicle-block",
  "vehicle-check",
  "vehicle-edit",
  "vehicle-new",
  "vehicle-repair",
  "vehicle-retire",
  "vehicle-fault",
] as const;
