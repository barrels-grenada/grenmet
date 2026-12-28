"use server";

import { revalidatePath } from "next/cache";
import type { BalanceImportState } from "@/lib/balance-import-state";
import { CSV_MAX_CHARS } from "@/lib/balance-import-state";
import { importStaffBalances } from "@/lib/hr-setup-balance-import";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";

const NO_ACCESS = "You cannot import leave balances in this organisation.";

function error(message: string): BalanceImportState {
  return { status: "error", message };
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
}

/**
 * Check or post opening leave balances. The slug is re-checked first. A CSV
 * file wins over pasted rows. Nothing is posted unless the person pressed
 * "Post balances"; the API still refuses a file with any invalid row.
 */
export async function importBalancesAction(
  orgSlug: string,
  _previous: BalanceImportState,
  data: FormData
): Promise<BalanceImportState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/balance-import`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const source = text(data, "source").trim();
  const asOf = text(data, "asOf");
  if (source.length < 3) {
    return error("Say where the figures came from (at least 3 characters).");
  }
  if (source.length > 100) {
    return error("Keep the source to 100 characters or fewer.");
  }
  if (!asOf) {
    return error("Choose the date the balances are as of.");
  }
  const file = data.get("file");
  let csv = text(data, "csv");
  if (file instanceof File && file.size > 0) {
    if (file.size > CSV_MAX_CHARS) {
      return error("That file is too large. Split it and import in parts.");
    }
    csv = await file.text();
  }
  if (csv.trim() === "") {
    return error("Upload a CSV file or paste the rows.");
  }
  if (csv.length > CSV_MAX_CHARS) {
    return error("That file is too large. Split it and import in parts.");
  }
  const apply = text(data, "intent") === "apply";
  const outcome = await importStaffBalances(
    session.accessToken,
    access.organisation.id,
    { apply, asOf, csv, source }
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "balance file"));
  }
  const result = outcome.value;
  if (result.applied) {
    revalidatePath(`/${orgSlug}/setup/baseline`, "layout");
    return {
      status: "done",
      message: `Posted ${result.valid} opening balance(s).`,
      result,
    };
  }
  return {
    status: result.invalid > 0 ? "error" : "done",
    message:
      result.invalid > 0
        ? `${result.valid} of ${result.total} rows are valid. Fix the ${result.invalid} problem row(s), then check again.`
        : `All ${result.total} rows are valid. Press Post balances to save them.`,
    result,
  };
}
