import "server-only";
import type { BalanceImportResult } from "@barrelsgd/api-client";
import {
  balanceImportRequestSchema,
  balanceImportResultSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";

export interface BalanceImportFields {
  apply: boolean;
  asOf: string;
  csv: string;
  source: string;
}

/**
 * Check or post opening leave balances from a CSV
 * (`POST /hr/setup/staff/balances/import`, `hr.setup.manage`). The API reads
 * every row and posts only when `apply` is true and every row is valid.
 * `organisation_id` is the checked slug's, never the form's.
 */
export function importStaffBalances(
  accessToken: string,
  organisationId: string,
  fields: BalanceImportFields
): Promise<WriteOutcome<BalanceImportResult>> {
  const parsed = balanceImportRequestSchema.safeParse({
    organisation_id: organisationId,
    source: fields.source,
    as_of: fields.asOf,
    csv: fields.csv,
    apply: fields.apply,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-balance-import", () =>
    authApiFetch(
      getAuthConfig(),
      "/hr/setup/staff/balances/import",
      {
        parse: (payload: unknown) => balanceImportResultSchema.parse(payload),
      },
      { accessToken, method: "POST", body }
    )
  );
}
