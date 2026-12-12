import type { GrenadaAddress } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";

/** What a profile form shows after a save was refused. */
export interface ProfileFormState<Field extends string> {
  /** One sentence beside the field it is about. */
  fieldErrors: Partial<Record<Field, string>>;
  /** A sentence about the whole form (the save failed, sign in again). */
  formError: string | null;
  /** What the person typed, so a refused form is not emptied. */
  values: Record<Field, string>;
}

/** Pydantic puts this in front of a message a validator raised. */
const VALUE_ERROR_PREFIX = "Value error, ";

/** A text field of the form, trimmed; empty when missing or a file. */
export function readField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The API's field messages of a 422, for the named fields only. The API writes
 * these sentences for people; anything about another field is ignored.
 */
export function apiFieldErrors<Field extends string>(
  error: unknown,
  fields: readonly Field[]
): Partial<Record<Field, string>> {
  const found: Partial<Record<Field, string>> = {};
  if (!(isAuthApiError(error) && error.status === 422)) return found;
  for (const item of error.errors) {
    const field = fields.find((name) => item.loc.includes(name));
    if (field === undefined || found[field] !== undefined) continue;
    found[field] = item.msg.startsWith(VALUE_ERROR_PREFIX)
      ? item.msg.slice(VALUE_ERROR_PREFIX.length)
      : item.msg;
  }
  return found;
}

/** True when the API says the session no longer stands (sign in again). */
export function isSignedOut(error: unknown): boolean {
  return (
    isAuthApiError(error) && (error.status === 401 || error.status === 403)
  );
}

/** True when the API's per-account limit on profile saves was reached. */
export function isRateLimited(error: unknown): boolean {
  return isAuthApiError(error) && error.status === 429;
}

export const TOO_MANY_CHANGES =
  "Too many changes. Wait a minute, then try again.";

export const SIGN_IN_AGAIN =
  "Your sign-in has ended. Sign in again, then save.";

export const NAME_FIELDS = ["first_name", "last_name"] as const;
export type NameFormState = ProfileFormState<(typeof NAME_FIELDS)[number]>;

export const PREFERRED_NAME_FIELDS = ["preferred_name"] as const;
export type PreferredNameFormState = ProfileFormState<
  (typeof PREFERRED_NAME_FIELDS)[number]
>;

export const PHONE_FIELDS = ["phone"] as const;
export type PhoneFormState = ProfileFormState<(typeof PHONE_FIELDS)[number]>;

export const DOB_FIELDS = ["date_of_birth"] as const;
export type DateOfBirthFormState = ProfileFormState<
  (typeof DOB_FIELDS)[number]
>;

/** The later-only rule (ADR-0085 s5), said before the first save. */
export const DOB_RULES =
  "You can move your date of birth to a later date or remove it. You cannot move it earlier, and once you remove it you cannot add one again yourself. Contact Barrels support if a date is wrong.";

export const DOB_PURPOSE =
  "Optional. Accounts with no date of birth, or under 13, get safer settings by default.";

/** The API's `code` on the 403 for an earlier date or a re-add. */
export const DOB_LATER_ONLY_CODE = "date_of_birth_later_only";

export const DOB_REFUSED =
  "A date of birth can only move to a later date. Contact Barrels support to correct it.";

export const ADDRESS_FIELDS = ["line_1", "line_2", "town", "parish"] as const;
export type AddressFormState = ProfileFormState<
  (typeof ADDRESS_FIELDS)[number]
>;

/** Grenada's six parishes and two islands; the API's values, in reading order. */
export const PARISH_OPTIONS = [
  { label: "Saint George", value: "SAINT_GEORGE" },
  { label: "Saint Andrew", value: "SAINT_ANDREW" },
  { label: "Saint David", value: "SAINT_DAVID" },
  { label: "Saint John", value: "SAINT_JOHN" },
  { label: "Saint Mark", value: "SAINT_MARK" },
  { label: "Saint Patrick", value: "SAINT_PATRICK" },
  { label: "Carriacou", value: "CARRIACOU" },
  { label: "Petite Martinique", value: "PETITE_MARTINIQUE" },
] as const;

/** The address on one line, with the parish named in words. */
export function formatAddress(address: GrenadaAddress): string {
  const parish =
    PARISH_OPTIONS.find((option) => option.value === address.parish)?.label ??
    address.parish;
  return [address.line_1, address.line_2, address.town, parish, "Grenada"]
    .filter(Boolean)
    .join(", ");
}

/** What the address is for, said next to the field (#3427). */
export const ADDRESS_PURPOSE =
  "Optional. Used for deliveries and for businesses you book or buy from, only when you ask them to. Never shared without your say-so. Only Grenada addresses are accepted.";

export const USERNAME_FIELDS = ["username"] as const;
export type UsernameFormState = ProfileFormState<
  (typeof USERNAME_FIELDS)[number]
>;

/** What the person must understand before the first save (#2680). */
export const USERNAME_WARNING =
  "Choose carefully. You can change your username once, within 14 days. After that only Barrels support can change it, and your old username stays reserved for 90 days.";

export const USERNAME_RULES =
  "3 to 30 characters: lowercase letters, numbers, dots and underscores. It starts with a letter.";

/** The same sentence the API gives for a number it cannot read. */
export const PHONE_HELP =
  "Enter the phone number with its country code, for example +1 473 440 1234";

/** Fixed codes for the "saved" line on the "Personal info" page; nothing typed is echoed. */
export const SAVED_NOTICES: Readonly<Record<string, string>> = {
  name: "Name saved.",
  phone: "Phone number saved.",
  username: "Username saved.",
  "date-of-birth": "Date of birth saved.",
  "date-of-birth-removed": "Date of birth removed.",
  "phone-removed": "Phone number removed.",
  address: "Address saved.",
  "address-removed": "Address removed.",
};
