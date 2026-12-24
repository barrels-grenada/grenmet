import "server-only";
import type {
  TrainingEmployeeList,
  TrainingMatrixPublic,
  TrainingRecordList,
  TrainingRequirementList,
} from "@barrelsgd/api-client";
import {
  hrCreateTrainingRecordBodySchema,
  hrCreateTrainingRecordStatus201Schema,
  hrCreateTrainingRequirementBodySchema,
  hrCreateTrainingRequirementStatus201Schema,
  hrGetTrainingEmployeesStatus200Schema,
  hrGetTrainingMatrixStatus200Schema,
  hrGetTrainingRecordsStatus200Schema,
  hrGetTrainingRequirementsStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { HrLoad } from "@/lib/hr-load";
import { readHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export const TRAINING_PAGE_SIZE = 20;

export type TrainingLoad<T> = HrLoad<T>;

/**
 * The people whose training the caller may see
 * (`GET /hr/training-employees`). FastAPI applies the training scope.
 */
export function loadTrainingEmployees(
  accessToken: string,
  organisationId: string,
  search: string,
  page: number
): Promise<TrainingLoad<TrainingEmployeeList>> {
  const query: Record<string, string> = {
    organisation_id: organisationId,
    page: String(page),
    size: String(TRAINING_PAGE_SIZE),
  };
  if (search) {
    query.search = search;
  }
  return readHr(
    "hr-training-employees",
    "/hr/training-employees",
    query,
    (payload) => hrGetTrainingEmployeesStatus200Schema.parse(payload),
    accessToken
  );
}

/** Training history (`GET /hr/training-records`): of `userId`, or the caller's own for null. */
export function loadTrainingRecords(
  accessToken: string,
  organisationId: string,
  userId: string | null,
  includeArchived: boolean,
  { page = 1, size = 100 }: { page?: number; size?: number } = {}
): Promise<TrainingLoad<TrainingRecordList>> {
  return readHr(
    "hr-training-records",
    "/hr/training-records",
    {
      organisation_id: organisationId,
      ...(userId ? { user_id: userId } : {}),
      include_archived: String(includeArchived),
      page: String(page),
      size: String(size),
    },
    (payload) => hrGetTrainingRecordsStatus200Schema.parse(payload),
    accessToken
  );
}

export type TrainingCreateOutcome =
  | { ok: true }
  | { ok: false; reason: "refused"; message: string }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "unavailable" };

/**
 * Add a training record (`POST /hr/training-records`). The API enforces that
 * the person belongs to the organisation and that the caller may add training
 * for that person's department; this function only validates the body shape.
 */
export async function createTrainingRecord(
  accessToken: string,
  input: unknown
): Promise<TrainingCreateOutcome> {
  const parsed = hrCreateTrainingRecordBodySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, reason: "invalid" };
  }
  try {
    await authApiFetch(
      getAuthConfig(),
      "/hr/training-records",
      {
        parse: (payload: unknown) =>
          hrCreateTrainingRecordStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: parsed.data }
    );
    return { ok: true };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if ([400, 403, 404, 409].includes(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    reportError(error, "hr-training-create");
    return { ok: false, reason: "unavailable" };
  }
}

export const MATRIX_PAGE_SIZE = 25;

export interface MatrixFilters {
  departmentId?: string;
  needsAction?: boolean;
  ownOnly?: boolean;
  page?: number;
  search?: string;
}

/** People against the training they need (`GET /hr/training-matrix`). */
export function loadTrainingMatrix(
  accessToken: string,
  organisationId: string,
  filters: MatrixFilters = {}
): Promise<TrainingLoad<TrainingMatrixPublic>> {
  const query: Record<string, string> = {
    organisation_id: organisationId,
    page: String(filters.page ?? 1),
    size: String(MATRIX_PAGE_SIZE),
  };
  if (filters.departmentId) {
    query.department_id = filters.departmentId;
  }
  if (filters.search) {
    query.search = filters.search;
  }
  if (filters.needsAction) {
    query.needs_action = "true";
  }
  if (filters.ownOnly) {
    query.own_only = "true";
  }
  return readHr(
    "hr-training-matrix",
    "/hr/training-matrix",
    query,
    (payload) => hrGetTrainingMatrixStatus200Schema.parse(payload),
    accessToken
  );
}

const REQUIREMENTS_PAGE_SIZE = 500;

/**
 * What each department and position needs (`GET /hr/training-requirements`),
 * every page of it: a department on a later page must not read as "nothing is
 * required". One page that fails fails the whole read.
 */
export async function loadTrainingRequirements(
  accessToken: string,
  organisationId: string
): Promise<TrainingLoad<TrainingRequirementList>> {
  const readPage = (page: number) =>
    readHr(
      "hr-training-requirements",
      "/hr/training-requirements",
      {
        organisation_id: organisationId,
        page: String(page),
        size: String(REQUIREMENTS_PAGE_SIZE),
      },
      (payload) => hrGetTrainingRequirementsStatus200Schema.parse(payload),
      accessToken
    );
  const start = await readPage(1);
  if (!start.ok) {
    return start;
  }
  const pages = Math.ceil(start.value.count / REQUIREMENTS_PAGE_SIZE);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
      readPage(index + 2)
    )
  );
  const data = [...start.value.data];
  for (const load of rest) {
    if (!load.ok) {
      return load;
    }
    data.push(...load.value.data);
  }
  return { ok: true, value: { ...start.value, data } };
}

/** Require a course (`POST /hr/training-requirements`). */
export async function saveTrainingRequirement(
  accessToken: string,
  input: unknown
): Promise<WriteOutcome<unknown>> {
  const parsed = hrCreateTrainingRequirementBodySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, reason: "invalid" };
  }
  return await runWrite("hr-training-requirement-save", () =>
    authApiFetch(
      getAuthConfig(),
      "/hr/training-requirements",
      {
        parse: (payload: unknown) =>
          hrCreateTrainingRequirementStatus201Schema.parse(payload),
      },
      { accessToken, body: parsed.data, method: "POST" }
    )
  );
}

/** Stop requiring a course (`DELETE /hr/training-requirements/{id}`). */
export function removeTrainingRequirement(
  accessToken: string,
  requirementId: string
): Promise<WriteOutcome<unknown>> {
  return runWrite("hr-training-requirement-remove", () =>
    authApiFetchResponse(
      getAuthConfig(),
      `/hr/training-requirements/${encodeURIComponent(requirementId)}`,
      { accessToken, method: "DELETE" }
    )
  );
}
