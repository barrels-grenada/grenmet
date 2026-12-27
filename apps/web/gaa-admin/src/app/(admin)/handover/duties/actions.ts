"use server";

import type { ShiftDuty } from "@barrelsgd/api-client";
import {
  aviationmetUpdateSettings,
  aviationSettingsUpdateSchema,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { reportError } from "@/lib/report-error";
import type { NotSent } from "../../_components/home-loaders";
import { clientForAccount } from "../../_components/home-loaders";
import { loadOrganisation } from "../../_components/shift-loaders";

export type Saved = NotSent | { ok: true };

const REFUSED: Partial<Record<number, string>> = {
  401: "Sign in again, then save once more.",
  403: "Your account cannot change what the shifts owe.",
  409: "Not saved. Somebody else changed this list after you opened it. Reload the page and look before you change it.",
  422: "Not saved. Each forecast is owed once a day, outlooks are at least six hours apart, and a season has a first and a last day that exist.",
};

/**
 * Saves the forecasts the shifts owe; null goes back to the usual ones. `account`
 * opened the page, and `before` is what it showed.
 */
export async function saveDuties(
  account: string,
  duties: ShiftDuty[] | null,
  before: ShiftDuty[] | null
): Promise<Saved> {
  const parsed = aviationSettingsUpdateSchema.safeParse({
    shift_duties: duties,
    shift_duties_before: before,
  });
  if (!parsed.success) {
    return { error: "Fill in every time, such as 07:00." };
  }
  try {
    const signer = await clientForAccount(account);
    if ("error" in signer) return signer;
    const mine = await loadOrganisation();
    if (!(mine.ok && mine.data)) {
      return { error: "Your account could not be checked. Try again." };
    }
    const { data, response } = await aviationmetUpdateSettings({
      body: parsed.data,
      client: signer.client,
      headers: { "X-Barrels-Organisation": mine.data },
      throwOnError: false,
    });
    if (data) {
      for (const path of ["/", "/handover", "/handover/duties"]) {
        revalidatePath(path);
      }
      return { ok: true };
    }
    const refused = REFUSED[response?.status ?? 0];
    if (refused) return { error: refused };
    throw new Error("Saving the shift duties failed");
  } catch (error) {
    reportError(error, "dashboard");
    return {
      error:
        "We cannot tell whether it was saved. Reload the page and look before you try again.",
    };
  }
}
