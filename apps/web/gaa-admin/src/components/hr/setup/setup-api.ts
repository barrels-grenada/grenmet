import {
  balanceInputSchema,
  gradeInputSchema,
  hrAddStaffMember,
  hrGetSetupGrades,
  hrGetSetupPolicies,
  hrGetStaffSetup,
  hrImportCatalogue,
  hrOffboardStaff,
  hrPreviewCatalogue,
  hrUpdateSetupGrade,
  hrUpdateSetupPolicy,
  hrUpdateStaffBalance,
  hrUpdateStaffSetup,
  policyInputSchema,
  staffAddInputSchema,
  staffInputSchema,
} from "@barrelsgd/api-client";

export const readStaff = (organisationId?: string, unassigned = false) =>
  hrGetStaffSetup({
    query: {
      organisation_id: unassigned ? undefined : organisationId,
      unassigned,
    },
  }).unwrap();
export const readGrades = (organisationId?: string) =>
  hrGetSetupGrades({ query: { organisation_id: organisationId } }).unwrap();
export const readPolicies = (organisationId?: string) =>
  hrGetSetupPolicies({ query: { organisation_id: organisationId } }).unwrap();
export const saveStaff = (id: string, body: unknown) =>
  hrUpdateStaffSetup({
    path: { user_id: id },
    body: staffInputSchema.parse(body),
  }).unwrap();
export const saveGrade = (id: string, body: unknown) =>
  hrUpdateSetupGrade({
    path: { grade_id: id },
    body: gradeInputSchema.parse(body),
  }).unwrap();
export const savePolicy = (key: string, body: unknown) =>
  hrUpdateSetupPolicy({
    path: { key },
    body: policyInputSchema.parse(body),
  }).unwrap();
export const offboardStaff = (id: string) =>
  hrOffboardStaff({
    path: { user_id: id },
  }).unwrap();
export const recordBalance = (id: string, body: unknown) =>
  hrUpdateStaffBalance({
    path: { user_id: id },
    body: balanceInputSchema.parse(body),
  }).unwrap();

export const previewCatalogue = (departmentId: string) =>
  hrPreviewCatalogue({
    query: { department_id: departmentId },
  }).unwrap();
export const importCatalogue = (departmentId: string) =>
  hrImportCatalogue({
    body: { department_id: departmentId },
  }).unwrap();

export const addStaff = (body: unknown) =>
  hrAddStaffMember({ body: staffAddInputSchema.parse(body) }).unwrap();
