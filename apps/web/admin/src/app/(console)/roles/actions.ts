"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createRole,
  deleteRole,
  grantRoleLink,
  listPeople,
  updateRole,
} from "@/lib/roles-api";
import { refusedRoleState, refusedWrite } from "@/lib/roles-errors";
import type { RoleFormState } from "@/lib/roles-form";
import {
  isUuid,
  nextRoleState,
  parseRoleFields,
  roleNoticeFor,
} from "@/lib/roles-form";
import { requireGate } from "@/lib/staff-gate";

// Every write goes through FastAPI, which re-checks the superuser, the authenticator and
// any step-up. Refusals come back as fixed wording; API text only reaches form state.

async function staffToken(returnTo: string): Promise<string> {
  const gate = await requireGate(returnTo);
  if (gate.status !== "staff") redirect("/");
  return gate.accessToken;
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** Revalidate and send the user back with a fixed notice code. */
function back(path: string, code: string): never {
  revalidatePath(path);
  redirect(`${path}?notice=${code}` as Route);
}

export async function createRoleAction(
  previous: RoleFormState,
  formData: FormData
): Promise<RoleFormState> {
  const parsed = parseRoleFields(formData);
  if (!parsed.ok) {
    return nextRoleState(previous, {
      message: parsed.message,
      values: parsed.values,
    });
  }
  const token = await staffToken("/roles");
  let roleId: string;
  try {
    roleId = (await createRole(token, parsed.value)).id;
  } catch (error) {
    return refusedRoleState(previous, error, "admin-roles", parsed.values);
  }
  revalidatePath("/roles");
  back(`/roles/${roleId}`, "role-created");
}

export async function updateRoleAction(
  previous: RoleFormState,
  formData: FormData
): Promise<RoleFormState> {
  const roleId = readField(formData, "role_id");
  if (!isUuid(roleId)) {
    return nextRoleState(previous, {
      message: "That role could not be found.",
    });
  }
  const parsed = parseRoleFields(formData);
  if (!parsed.ok) {
    return nextRoleState(previous, {
      message: parsed.message,
      values: parsed.values,
    });
  }
  const token = await staffToken(`/roles/${roleId}`);
  try {
    await updateRole(token, roleId, parsed.value);
  } catch (error) {
    return refusedRoleState(previous, error, "admin-roles", parsed.values);
  }
  revalidatePath("/roles");
  revalidatePath(`/roles/${roleId}`);
  return nextRoleState(previous, {
    notice: roleNoticeFor("role-saved"),
    values: parsed.values,
  });
}

/** Refused while anyone still holds the role; the API's message is shown in the form. */
export async function deleteRoleAction(
  previous: RoleFormState,
  formData: FormData
): Promise<RoleFormState> {
  const roleId = readField(formData, "role_id");
  if (!isUuid(roleId)) {
    return nextRoleState(previous, {
      message: "That role could not be found.",
    });
  }
  const token = await staffToken(`/roles/${roleId}`);
  try {
    await deleteRole(token, roleId);
  } catch (error) {
    return refusedRoleState(previous, error, "admin-roles");
  }
  revalidatePath("/roles");
  back("/roles", "role-deleted");
}

/** Grant a console role to a person found by their exact email address. */
export async function grantRoleByEmailAction(
  formData: FormData
): Promise<void> {
  const roleId = readField(formData, "role_id");
  if (!isUuid(roleId)) back("/roles", "not-found");
  const path = `/roles/${roleId}`;
  const email = readField(formData, "email").toLowerCase();
  const token = await staffToken(path);
  let personId: string | undefined;
  let notice = "";
  try {
    const people = await listPeople(token, {
      page: 1,
      search: email,
      size: 50,
    });
    personId = people.data.find((p) => p.email.toLowerCase() === email)?.id;
  } catch (error) {
    notice = refusedWrite(error, "admin-roles").notice;
  }
  if (notice) back(path, notice);
  if (!personId) back(path, "person-not-found");
  try {
    await grantRoleLink(token, personId, roleId);
  } catch (error) {
    notice = refusedWrite(error, "admin-roles").notice;
  }
  back(path, notice || "role-granted");
}
