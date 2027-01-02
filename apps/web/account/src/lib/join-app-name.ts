import { appById } from "@barrelsgd/ui/lib/app-catalogue";
import { appIdForAuthKey } from "@barrelsgd/ui/lib/app-status";

const APP_KEY = /^[a-z][a-z0-9-]{1,49}$/u;

/** Apps a person can be refused by that the shared catalogue does not list. */
const UNLISTED: Readonly<Record<string, string>> = {
  bus: "Bus",
  cap: "CAP warning desk",
  carpark: "Barrels Parking",
  "gaa-admin": "GMS Admin",
  gmsdash: "GMS Pro",
  ops: "Operations picture",
};

/**
 * Staff apps: joining the organisation does not open them. The API decides the same
 * from its app registry (`join_requests.staff_setup_url`).
 */
const STAFF_APPS: ReadonlySet<string> = new Set([
  "cap",
  "gaa-admin",
  "hr",
  "ops",
]);

/** What a staff app needs on top of that, in the API's words (`join_requests._STAFF_EXTRA`). */
const STAFF_EXTRA: Readonly<Record<string, string>> = {
  cap: "The warning desk also needs a warning role.",
  ops: "The picture, log and incidents also need a role in the organisation, given by its owner or administrator.",
};

/** The app a link names, or null: a key nobody knows is dropped, never shown. */
export function joinApp(key: string | null | undefined): {
  readonly key: string;
  readonly name: string;
  readonly staff: boolean;
  readonly note: string | null;
} | null {
  if (!(key && APP_KEY.test(key))) return null;
  const name =
    appById(appIdForAuthKey(key) ?? key)?.name ??
    (Object.hasOwn(UNLISTED, key) ? UNLISTED[key] : undefined);
  if (!name) return null;
  const note = Object.hasOwn(STAFF_EXTRA, key)
    ? (STAFF_EXTRA[key] ?? null)
    : null;
  return { key, name, staff: STAFF_APPS.has(key), note };
}
