import "server-only";

import type { CataloguePreview } from "@barrelsgd/api-client";
import {
  catalogueApplySchema,
  departmentUpdateSchema,
  hrImportCatalogue,
  hrImportCatalogueStatus200Schema,
  hrPreviewCatalogue,
  hrPreviewCatalogueStatus200Schema,
  hrUpdateDepartment,
  hrUpdateDepartmentStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

const INVALID = { ok: false, reason: "invalid" } as const;

/** The API keeps ready-made grades and approval rules for the Met Office only. */
const WITH_STANDARD_SETUP = new Set(["gms", "meteorological_department"]);

export const hasStandardSetup = (departmentId: string) =>
  WITH_STANDARD_SETUP.has(departmentId);

/** How many parts of the ready-made setup a department lacks. */
export function countMissing(preview: CataloguePreview): number {
  return (
    preview.missing_grade_ids.length +
    preview.missing_policy_keys.length +
    preview.missing_workflow_types.length
  );
}

/** Give a department another name (`PATCH /hr/departments/{id}`, `hr.departments.manage`). */
export function renameDepartment(
  accessToken: string,
  departmentId: string,
  name: string
): Promise<WriteOutcome<{ name: string }>> {
  const parsed = departmentUpdateSchema.safeParse({ name });
  if (!parsed.success) {
    return Promise.resolve(INVALID);
  }
  const body = parsed.data;
  return sendHr("hr-setup-department-rename", accessToken, async (client) =>
    hrUpdateDepartmentStatus200Schema.parse(
      await hrUpdateDepartment({
        body,
        client,
        path: { department_id: departmentId },
      }).unwrap()
    )
  );
}

/** What the ready-made setup would add (`GET /hr/setup/catalogue`). Changes nothing. */
export function loadStandardSetup(
  accessToken: string,
  departmentId: string
): Promise<HrLoad<CataloguePreview>> {
  return loadHr("hr-setup-catalogue", accessToken, async (client) =>
    hrPreviewCatalogueStatus200Schema.parse(
      await hrPreviewCatalogue({
        client,
        query: { department_id: departmentId },
      }).unwrap()
    )
  );
}

/** Add only what is missing (`POST /hr/setup/catalogue`, `hr.catalogue.apply`). */
export function addStandardSetup(
  accessToken: string,
  departmentId: string
): Promise<WriteOutcome<CataloguePreview>> {
  const parsed = catalogueApplySchema.safeParse({
    department_id: departmentId,
  });
  if (!parsed.success) {
    return Promise.resolve(INVALID);
  }
  const body = parsed.data;
  return sendHr("hr-setup-catalogue-add", accessToken, async (client) =>
    hrImportCatalogueStatus200Schema.parse(
      await hrImportCatalogue({ body, client }).unwrap()
    )
  );
}
