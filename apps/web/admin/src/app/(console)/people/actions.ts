"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { RestoreState } from "@/lib/restore-account-form";
import {
  nextRestoreState,
  parseRestore,
  RESTORE_REFUSED,
  RESTORE_STEP_UP_MESSAGE,
  SIGNED_OUT_MESSAGE,
} from "@/lib/restore-account-form";
import {
  getUser,
  grantRoleLink,
  listPeople,
  listRoleAssignments,
  readRole,
  restoreClosedAccount,
  revokeRoleAssignment,
  revokeRoleLink,
} from "@/lib/roles-api";
import { refusedWrite } from "@/lib/roles-errors";
import { isUuid } from "@/lib/roles-form";
import { getSectionGate, requireGate } from "@/lib/staff-gate";

// Plain role links and organisation assignments on one person. The API re-checks the
// superuser, the authenticator and any step-up; refusals become fixed notice codes.
// A revoke is only reported as done after the person is read again: the API's
// `role_names` merges plain links with organisation assignments, so a 204 alone can hide
// a role that is still held through the other one.

async function staffToken(returnTo: string): Promise<string> {
  const gate = await requireGate(returnTo);
  if (gate.status !== "staff") redirect("/");
  return gate.accessToken;
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function back(path: string, code: string): never {
  revalidatePath(path);
  redirect(`${path}?notice=${code}` as Route);
}

type AfterChange = "clear" | "held" | "unknown";

/**
 * Re-read the person after a revoke. The role is `held` while a live organisation
 * assignment or a plain link still has it, `clear` when neither does, and `unknown` when
 * the person cannot be read back.
 */
async function heldAfterChange(
  token: string,
  userId: string,
  roleId: string
): Promise<AfterChange> {
  try {
    const [user, assignments, role] = await Promise.all([
      getUser(token, userId),
      listRoleAssignments(token, userId),
      readRole(token, roleId),
    ]);
    if (assignments.data.some((a) => a.is_effective && a.role_id === roleId)) {
      return "held";
    }
    const page = await listPeople(token, {
      page: 1,
      search: user.email,
      size: 50,
    });
    const row = page.data.find(
      (candidate) => candidate.email.toLowerCase() === user.email.toLowerCase()
    );
    if (!row) return "unknown";
    return (row.role_names ?? []).includes(role.name) ? "held" : "clear";
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    return "unknown";
  }
}

function noticeAfterRevoke(state: AfterChange): string {
  if (state === "clear") return "role-revoked";
  if (state === "held") return "role-still-held";
  return "role-unverified";
}

/** Grant (`intent=grant`) or revoke (`intent=revoke`) a plain role link. */
export async function setPersonRoleAction(formData: FormData): Promise<void> {
  const userId = readField(formData, "user_id");
  const roleId = readField(formData, "role_id");
  const intent = readField(formData, "intent");
  if (!isUuid(userId)) back("/people", "not-found");
  const path = `/people/${userId}`;
  if (!isUuid(roleId) || (intent !== "grant" && intent !== "revoke")) {
    back(path, "failed");
  }
  const token = await staffToken(path);
  let notice = "";
  try {
    if (intent === "grant") {
      await grantRoleLink(token, userId, roleId);
    } else {
      await revokeRoleLink(token, userId, roleId);
    }
  } catch (error) {
    notice = refusedWrite(error, "admin-people").notice;
  }
  if (notice) back(path, notice);
  if (intent === "grant") back(path, "role-granted");
  back(path, noticeAfterRevoke(await heldAfterChange(token, userId, roleId)));
}

/** Revoke one organisation role assignment (ADR-0070 section 6), then re-read the person. */
export async function revokeAssignmentAction(
  formData: FormData
): Promise<void> {
  const userId = readField(formData, "user_id");
  const assignmentId = readField(formData, "assignment_id");
  const roleId = readField(formData, "role_id");
  if (!isUuid(userId)) back("/people", "not-found");
  const path = `/people/${userId}`;
  if (!isUuid(assignmentId)) back(path, "not-found");
  const token = await staffToken(path);
  let notice = "";
  try {
    await revokeRoleAssignment(token, assignmentId);
  } catch (error) {
    notice = refusedWrite(error, "admin-people").notice;
  }
  if (notice) back(path, notice);
  if (!isUuid(roleId)) back(path, "role-unverified");
  back(path, noticeAfterRevoke(await heldAfterChange(token, userId, roleId)));
}

/** Restore an account that its owner closed (#5140). A refusal keeps what was typed. */
export async function restoreAccountAction(
  previous: RestoreState,
  formData: FormData
): Promise<RestoreState> {
  const userId = readField(formData, "user_id");
  if (!isUuid(userId)) back("/people", "not-found");
  const path = `/people/${userId}`;
  const parsed = parseRestore(formData);
  if (!parsed.ok) {
    return nextRestoreState(previous, parsed.values, parsed.message);
  }
  const gate = await getSectionGate(path);
  if (gate.status === "signed-out") {
    return nextRestoreState(previous, parsed.values, SIGNED_OUT_MESSAGE);
  }
  if (gate.status !== "staff") redirect("/");
  try {
    await restoreClosedAccount(gate.accessToken, userId, parsed.choices);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 401) {
      return nextRestoreState(previous, parsed.values, SIGNED_OUT_MESSAGE);
    }
    const refused = refusedWrite(error, "admin-people");
    const status = isAuthApiError(error) ? error.status : 0;
    return nextRestoreState(
      previous,
      parsed.values,
      refused.stepUp
        ? RESTORE_STEP_UP_MESSAGE
        : (RESTORE_REFUSED[status] ?? refused.message),
      refused.stepUp
    );
  }
  back(path, "account-restored");
}
