import "server-only";
import type {
  TrainingEmployeeList,
  TrainingRecordList,
} from "@barrelsgd/api-client";
import {
  hrCreateTrainingRecordBodySchema,
  hrCreateTrainingRecordStatus201Schema,
  hrGetTrainingEmployeesStatus200Schema,
  hrGetTrainingRecordsStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export const TRAINING_PAGE_SIZE = 20;

export type TrainingLoad<T> =
  | { ok: true; value: T }
  /** FastAPI refused (403/404): no training access here. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

async function read<T>(
  scope: string,
  path: string,
  query: Record<string, string>,
  parse: (payload: unknown) => T,
  accessToken: string
): Promise<TrainingLoad<T>> {
  try {
    const value = await authApiFetch(
      getAuthConfig(),
      `${path}?${new URLSearchParams(query)}`,
      { parse },
      { accessToken }
    );
    return { ok: true, value };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, scope);
    return { ok: false, reason: "unavailable" };
  }
}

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
  return read(
    "hr-training-employees",
    "/hr/training-employees",
    query,
    (payload) => hrGetTrainingEmployeesStatus200Schema.parse(payload),
    accessToken
  );
}

/** One person's training history (`GET /hr/training-records`). */
export function loadTrainingRecords(
  accessToken: string,
  organisationId: string,
  userId: string,
  includeArchived: boolean
): Promise<TrainingLoad<TrainingRecordList>> {
  return read(
    "hr-training-records",
    "/hr/training-records",
    {
      organisation_id: organisationId,
      user_id: userId,
      include_archived: String(includeArchived),
      size: "100",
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
