import "server-only";
import type { GradeSetup } from "@barrelsgd/api-client";
import {
  gradeInputSchema,
  hrUpdateSetupGradeStatus200Schema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";

export interface GradeFields {
  band: string;
  code: string;
  departmentId: string;
  isActive: boolean;
  label: string;
  rank: number;
}

/**
 * Create or update a grade (`PUT /hr/setup/grades/{id}`, `hr.setup.manage`,
 * checked by the API for the department's organisation). A new grade gets a
 * random id, so ids never clash between organisations; an edit keeps its id.
 */
export function saveGrade(
  accessToken: string,
  gradeId: string,
  fields: GradeFields
): Promise<WriteOutcome<GradeSetup>> {
  const parsed = gradeInputSchema.safeParse({
    department_id: fields.departmentId,
    code: fields.code,
    label: fields.label,
    rank: fields.rank,
    establishment_band: fields.band || null,
    is_active: fields.isActive,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite(
    "hr-setup-grade-save",
    async () =>
      await authApiFetch(
        getAuthConfig(),
        `/hr/setup/grades/${encodeURIComponent(gradeId)}`,
        {
          parse: (payload: unknown) =>
            hrUpdateSetupGradeStatus200Schema.parse(payload),
        },
        { accessToken, method: "PUT", body }
      )
  );
}
