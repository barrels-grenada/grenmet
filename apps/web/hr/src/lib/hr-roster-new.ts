import "server-only";
import type {
  RosterGridImportRequest,
  RosterGridImportResult,
  RosterGridPreview,
  RosterPeriodPublic,
} from "@barrelsgd/api-client";
import {
  hrCreatePeriod,
  hrCreatePeriodStatus201Schema,
  hrImportGrid,
  hrImportGridStatus200Schema,
  hrValidateGrid,
  hrValidateGridStatus200Schema,
} from "@barrelsgd/api-client";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import type { RosterMonth } from "@/lib/roster-month";
import { withRules } from "@/lib/rule-write";

/** A month of shifts takes longer than one record. */
const IMPORT_TIMEOUT_MS = 60_000;

/** An empty draft roster for one month. */
export function createRosterMonth(
  accessToken: string,
  departmentId: string,
  month: RosterMonth
): Promise<WriteOutcome<RosterPeriodPublic>> {
  return sendHr("hr-roster-create", accessToken, async (client) =>
    hrCreatePeriodStatus201Schema.parse(
      await hrCreatePeriod({
        body: {
          department_id: departmentId,
          period_end: month.end,
          period_start: month.start,
        },
        client,
      }).unwrap()
    )
  );
}

/** What an import would do; nothing is saved. */
export function checkRosterFile(
  accessToken: string,
  body: RosterGridImportRequest
): Promise<WriteOutcome<RosterGridPreview>> {
  return sendHr("hr-roster-file-check", accessToken, async (client) =>
    hrValidateGridStatus200Schema.parse(
      await hrValidateGrid({ body, client }).unwrap()
    )
  );
}

/**
 * Import the file into the month's roster, which is made when it is not there. A
 * published roster can break rules: then nothing is saved until there is a reason.
 */
export function importRosterFile(
  accessToken: string,
  body: RosterGridImportRequest
): Promise<
  WriteOutcome<{ result: RosterGridImportResult | null; rules: string[] }>
> {
  return sendHr(
    "hr-roster-import",
    accessToken,
    async (client) => {
      let result: RosterGridImportResult | null = null;
      const { rules } = await withRules(async () => {
        result = hrImportGridStatus200Schema.parse(
          await hrImportGrid({ body, client }).unwrap()
        );
      });
      return { result, rules };
    },
    IMPORT_TIMEOUT_MS
  );
}
