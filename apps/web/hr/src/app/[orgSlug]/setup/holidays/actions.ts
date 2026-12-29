"use server";

import { revalidatePath } from "next/cache";
import { createHoliday, updateHoliday } from "@/lib/hr-setup-holidays";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { parseHolidayForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change holidays in this organisation.";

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
