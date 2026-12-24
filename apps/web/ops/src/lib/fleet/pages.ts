/** What the shared guards need to know about the vehicle pages (#1873). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const FLEET_PAGE = new RegExp(
  `^/${SLUG}/vehicles/${ID}(?:/check)?$`,
  "u"
);

const VEHICLE_STEP = new RegExp(
  `^vehicles/(${ID})/(check|block|release|fault)$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function fleetFormPage(org: string, route: string): string | null {
  const [, id, step] = VEHICLE_STEP.exec(route) ?? [];
  if (!id) return null;
  const page = `/${org}/vehicles/${id}`;
  return step === "check" ? `${page}/check` : page;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const FLEET_SUBJECT = {
  "vehicle-block": "The vehicle is blocked.",
  "vehicle-check": "The check is saved.",
  "vehicle-fault": "The fault is reported.",
  "vehicle-release": "The vehicle is released. Check it before the next drive.",
} as const;

/** Forms with a text field, which the redirect after a plain post empties. */
export const FLEET_TYPED = [
  "vehicle-block",
  "vehicle-check",
  "vehicle-fault",
] as const;
