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

/** The app a link names, or null: a key nobody knows is dropped, never shown. */
export function joinApp(
  key: string | null | undefined
): { readonly key: string; readonly name: string } | null {
  if (!(key && APP_KEY.test(key))) return null;
  const name =
    appById(appIdForAuthKey(key) ?? key)?.name ??
    (Object.hasOwn(UNLISTED, key) ? UNLISTED[key] : undefined);
  return name ? { key, name } : null;
}
