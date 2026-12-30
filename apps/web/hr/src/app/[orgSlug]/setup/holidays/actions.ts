"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createHoliday,
  loadHolidays,
  removeHoliday,
  updateHoliday,
} from "@/lib/hr-setup-holidays";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { requirePageSession } from "@/lib/page-session";
import { parseHolidayForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change holidays in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const CHANGED =
  "Somebody changed or removed this holiday since this page was opened. Nothing has changed now. Load the page again.";

/**
 * Add a public holiday (`holidayId` empty) or edit one. Holidays belong to
 * the country, not an organisation: the slug is still checked so a person
 * only acts from an organisation they belong to, and the API decides with the
 * `roster.holidays.manage` key.
 */
export async function saveHolidayAction(
  orgSlug: string,
  holidayId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/holidays`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const parsed = parseHolidayForm(data);
  if (!parsed.ok) {
    return { status: "error", message: parsed.message };
  }
  const outcome = holidayId
    ? await updateHoliday(session.accessToken, holidayId, parsed.value)
    : await createHoliday(session.accessToken, parsed.value);
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "holiday"),
    };
  }
  revalidatePath(`/${orgSlug}/setup/holidays`);
  return { status: "done", message: `${outcome.value.name} saved.` };
}

/**
 * Remove a public holiday for every organisation (`roster.holidays.remove`, checked by the
 * API), and go back to the list of its year.
 */
export async function removeHolidayAction(
  orgSlug: string,
  holidayId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(orgSlug, "setup/holidays", data, NO_ACCESS);
  if (!opened.ok) {
    return opened.state;
  }
  if (data.get("sure") !== "on") {
    return refused("Tick the box first. Nothing has changed.");
  }
  // The API has no version of a holiday, so the one that is stored is compared with
  // the one the page showed: an old page removes nothing that was corrected since.
  const shownDate = formText(data, "shown_date");
  const year = shownDate.slice(0, 4);
  const stored = await loadHolidays(opened.accessToken, Number(year));
  if (!stored.ok) {
    return refused(stored.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const holiday = stored.holidays.find((item) => item.id === holidayId);
  if (
    holiday?.holiday_date !== shownDate ||
    holiday.name !== data.get("shown_name")
  ) {
    return refused(CHANGED);
  }
  const outcome = await removeHoliday(opened.accessToken, holidayId);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "holiday"));
  }
  revalidatePath(`/${orgSlug}/setup/holidays`);
  const query = new URLSearchParams({ removed: "1", year });
  redirect(`/${opened.organisation.slug}/setup/holidays?${query}`);
}
