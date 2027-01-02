import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";

/** Where an account that its owner deleted is brought back. Its emails link here too. */
export const RESTORE_PATH = "/restore" as Route;

/**
 * The API's stable code on a 403 to a person who proved the account is theirs: it is
 * closed and can still be restored (#5140). A stranger never gets it.
 */
const ACCOUNT_CLOSED_CODE = "account_closed";

export function isAccountClosed(error: unknown): boolean {
  return isAuthApiError(error) && error.code === ACCOUNT_CLOSED_CODE;
}

const FINAL_DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  month: "long",
  timeZone: "America/Grenada",
  year: "numeric",
});

/** "30 January 2027 at 8:27 pm, Grenada time": the same moment as in the emails. */
export function finalDate(value: string): string {
  return `${FINAL_DATE.format(new Date(value))}, Grenada time`;
}
