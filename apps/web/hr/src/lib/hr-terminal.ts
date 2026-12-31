import "server-only";
import type {
  BodyHrImportTerminalPunches,
  DepartmentMemberPublic,
  TerminalAttentionOutcome,
  TerminalImportPublic,
  TerminalPunchesPublic,
  TerminalReprocessPublic,
  TerminalUserPublic,
  TerminalUsersPublic,
} from "@barrelsgd/api-client";
import {
  hrAddTerminalUserBodySchema,
  hrAddTerminalUserStatus201Schema,
  hrImportTerminalPunches,
  hrImportTerminalPunchesStatus201Schema,
  hrListDepartmentMembersStatus200Schema,
  hrListTerminalPunchesStatus200Schema,
  hrListTerminalUsersStatus200Schema,
  hrReprocessTerminalPunchesBodySchema,
  hrReprocessTerminalPunchesStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";
import { ATTENTION_PAGE_SIZE } from "@/lib/terminal-format";

export type TerminalLoad<T> =
  | { ok: true; value: T }
  /** The API refused the read (403, 404): roster management is needed. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

async function read<T>(
  scope: string,
  path: string,
  parse: (payload: unknown) => T,
  accessToken: string
): Promise<TerminalLoad<T>> {
  try {
    const value = await authApiFetch(
      getAuthConfig(),
      path,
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
 * Punches the import could not place, oldest first
 * (`GET /hr/attendance/terminal-punches`). The API checks `roster.manage` in
 * the department. `departmentId` must be one of the organisation's own.
 */
export function loadTerminalPunches(
  accessToken: string,
  departmentId: string,
  outcome: TerminalAttentionOutcome | undefined,
  offset: number
): Promise<TerminalLoad<TerminalPunchesPublic>> {
  const query = new URLSearchParams({
    department_id: departmentId,
    limit: String(ATTENTION_PAGE_SIZE),
    offset: String(offset),
  });
  if (outcome) {
    query.set("outcome", outcome);
  }
  return read(
    "hr-terminal-punches",
    `/hr/attendance/terminal-punches?${query}`,
    (payload) => hrListTerminalPunchesStatus200Schema.parse(payload),
    accessToken
  );
}

/** Device IDs linked to people in one department (`GET /hr/attendance/terminal-users`). */
export function loadTerminalUsers(
  accessToken: string,
  departmentId: string
): Promise<TerminalLoad<TerminalUsersPublic>> {
  const query = new URLSearchParams({ department_id: departmentId });
  return read(
    "hr-terminal-users",
    `/hr/attendance/terminal-users?${query}`,
    (payload) => hrListTerminalUsersStatus200Schema.parse(payload),
    accessToken
  );
}

/** The people a device ID may be linked to (`GET /hr/departments/{id}/members`). */
export function loadTerminalMembers(
  accessToken: string,
  departmentId: string
): Promise<TerminalLoad<DepartmentMemberPublic[]>> {
  return read(
    "hr-terminal-members",
    `/hr/departments/${encodeURIComponent(departmentId)}/members`,
    (payload) => hrListDepartmentMembersStatus200Schema.parse(payload).data,
    accessToken
  );
}

export type TerminalWrite<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "refused"; message: string }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "unavailable" };

async function write<T>(
  scope: string,
  call: () => Promise<T>
): Promise<TerminalWrite<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if ([400, 403, 404, 409].includes(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    reportError(error, scope);
    return { ok: false, reason: "unavailable" };
  }
}

/** Decide the held punches again (`POST /hr/attendance/terminal-punches/reprocess`). */
export function reprocessTerminalPunches(
  accessToken: string,
  departmentId: string
): Promise<TerminalWrite<TerminalReprocessPublic>> {
  const body = hrReprocessTerminalPunchesBodySchema.safeParse({
    department_id: departmentId,
  });
  if (!body.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  return write("hr-terminal-reprocess", () =>
    authApiFetch(
      getAuthConfig(),
      "/hr/attendance/terminal-punches/reprocess",
      {
        parse: (payload: unknown) =>
          hrReprocessTerminalPunchesStatus200Schema.parse(payload),
      },
      { accessToken, method: "POST", body: body.data }
    )
  );
}

/** Link a device ID to a person (`POST /hr/attendance/terminal-users`). Only the ID is stored. */
export function addTerminalUser(
  accessToken: string,
  input: unknown
): Promise<TerminalWrite<TerminalUserPublic>> {
  const body = hrAddTerminalUserBodySchema.safeParse(input);
  if (!body.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  return write("hr-terminal-add-user", () =>
    authApiFetch(
      getAuthConfig(),
      "/hr/attendance/terminal-users",
      {
        parse: (payload: unknown) =>
          hrAddTerminalUserStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: body.data }
    )
  );
}

/** Remove a link (`DELETE /hr/attendance/terminal-users/{id}`, answers 204). */
export function removeTerminalUser(
  accessToken: string,
  terminalUserId: string
): Promise<TerminalWrite<true>> {
  return write("hr-terminal-remove-user", async () => {
    await authApiFetchResponse(
      getAuthConfig(),
      `/hr/attendance/terminal-users/${encodeURIComponent(terminalUserId)}`,
      { accessToken, method: "DELETE" }
    );
    return true as const;
  });
}

/** Up to 1000 punches are decided one by one. */
const IMPORT_TIMEOUT_MS = 60_000;

/** Import the log of a terminal. The same file again imports nothing twice. */
export function importTerminalPunches(
  accessToken: string,
  form: FormData
): Promise<WriteOutcome<TerminalImportPublic>> {
  return sendHr(
    "hr-terminal-import",
    accessToken,
    async (client) =>
      hrImportTerminalPunchesStatus201Schema.parse(
        await hrImportTerminalPunches({
          // The generated client sends a ready form as it is.
          body: form as unknown as BodyHrImportTerminalPunches,
          client,
        }).unwrap()
      ),
    IMPORT_TIMEOUT_MS
  );
}
