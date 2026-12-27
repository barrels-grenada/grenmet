import {
  balanceInputSchema,
  gradeInputSchema,
  hrAddStaffMember,
  hrConfirmJobRoles,
  hrGetJobRoles,
  hrGetJobRolesPlan,
  hrGetSetupGrades,
  hrGetSetupPolicies,
  hrGetStaffSetup,
  hrImportCatalogue,
  hrImportJobs,
  hrOffboardStaff,
  hrPreviewCatalogue,
  hrPreviewJobImport,
  hrSaveJobRoles,
  hrUpdateSetupGrade,
  hrUpdateSetupPolicy,
  hrUpdateStaffBalance,
  hrUpdateStaffSetup,
  hrUseJobRolesStarter,
  jobRolesConfirmSchema,
  jobRolesInputSchema,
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

/** Every read of the roles that a job suggests (ADR-0055). */
export const JOB_ROLES_KEY = ["job-roles"] as const;
export const readJobRoles = (organisationId: string) =>
  hrGetJobRoles({ query: { organisation_id: organisationId } }).unwrap();
export const readJobRolesPlan = (gradeId: string, userId?: string) =>
  hrGetJobRolesPlan({
    query: { grade_id: gradeId, user_id: userId },
  }).unwrap();
export const saveJobRoles = (gradeId: string, body: unknown) =>
  hrSaveJobRoles({
    path: { grade_id: gradeId },
    body: jobRolesInputSchema.parse(body),
  }).unwrap();
export const startJobRoles = (departmentId: string) =>
  hrUseJobRolesStarter({ body: { department_id: departmentId } }).unwrap();
/** The jobs of the airport structure that a department does not have yet. */
export const readJobImport = (organisationId: string) =>
  hrPreviewJobImport({ query: { organisation_id: organisationId } }).unwrap();
export const importJobs = (departmentId: string, codes: string[]) =>
  hrImportJobs({ body: { department_id: departmentId, codes } }).unwrap();
export const confirmJobRoles = (userId: string, body: unknown) =>
  hrConfirmJobRoles({
    path: { user_id: userId },
    body: jobRolesConfirmSchema.parse(body),
  }).unwrap();
