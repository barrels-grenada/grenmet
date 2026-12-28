"use server";

import { revalidatePath } from "next/cache";
import { loadRosterDepartments } from "@/lib/hr-roster";
import type { TerminalWrite } from "@/lib/hr-terminal";
import {
  addTerminalUser,
  loadTerminalMembers,
  loadTerminalUsers,
  removeTerminalUser,
  reprocessTerminalPunches,
} from "@/lib/hr-terminal";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { countsSummary } from "@/lib/terminal-format";
import type { TerminalState } from "@/lib/terminal-state";

const NO_ACCESS = "You cannot manage terminal punches in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const DEVICE_ID = /^\S{1,32}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function error(message: string): TerminalState {
  return { status: "error", message };
}

type Checked =
  | { ok: true; accessToken: string }
  | { ok: false; state: TerminalState };

/**
 * The slug is re-checked against the person's own organisations, and the
 * department only counts when it is one of that organisation's own, read from
 * the API now. The form never supplies the organisation.
 */
async function check(
  orgSlug: string,
  departmentId: string,
  data: FormData
): Promise<Checked> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/terminal`,
    data
  );
  if (refusal) {
    return { ok: false as const, state: error(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { ok: false, state: error(NO_ACCESS) };
  }
  const departments = await loadRosterDepartments(
    session.accessToken,
    access.organisation.id
  );
  if (!departments.ok) {
    return {
      ok: false,
      state: error(
        departments.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS
      ),
    };
  }
  if (!departments.value.some((d) => d.id === departmentId)) {
    return { ok: false, state: error(NO_ACCESS) };
  }
  return { ok: true, accessToken: session.accessToken };
}

function failure(
  outcome: Exclude<TerminalWrite<unknown>, { ok: true }>,
  fallback: string
): TerminalState {
  if (outcome.reason === "refused") {
    return error(outcome.message);
  }
  return error(fallback);
}

/** Decide every held punch of the department again. The API checks `roster.manage` there. */
export async function decideAgainAction(
  orgSlug: string,
  departmentId: string,
  _previous: TerminalState,
  data: FormData
): Promise<TerminalState> {
  const checked = await check(orgSlug, departmentId, data);
  if (!checked.ok) {
    return checked.state;
  }
  const outcome = await reprocessTerminalPunches(
    checked.accessToken,
    departmentId
  );
  if (!outcome.ok) {
    return failure(outcome, "Held punches were not decided again. Try again.");
  }
  const { outcomes, processed, remaining } = outcome.value;
  const placed =
    (outcomes.recorded ?? 0) +
    (outcomes.already_recorded ?? 0) +
    (outcomes.repeat ?? 0);
  let more = "";
  if (remaining > 0) {
    // Punches that stay held are taken first again, so another press only
    // helps when this one placed something.
    more =
      placed > 0
        ? ` ${remaining} more are waiting: decide again to continue.`
        : ` ${remaining} more are waiting behind punches that still cannot be placed. Link their device IDs or fix the roster first.`;
  }
  revalidatePath(`/${orgSlug}/terminal`);
  return {
    status: "done",
    message: `Decided ${processed} held ${processed === 1 ? "punch" : "punches"}: ${countsSummary(outcomes)}.${more}`,
  };
}

/** Link a terminal device ID to a person of the department. Only the ID is stored. */
export async function linkDeviceAction(
  orgSlug: string,
  departmentId: string,
  _previous: TerminalState,
  data: FormData
): Promise<TerminalState> {
  const checked = await check(orgSlug, departmentId, data);
  if (!checked.ok) {
    return checked.state;
  }
  const rawDevice = data.get("device_user_id");
  const rawUser = data.get("user_id");
  const deviceId = typeof rawDevice === "string" ? rawDevice.trim() : "";
  const userId = typeof rawUser === "string" ? rawUser : "";
  if (!DEVICE_ID.test(deviceId)) {
    return error(
      "Enter the user ID shown on the terminal: up to 32 characters, no spaces."
    );
  }
  if (!UUID.test(userId)) {
    return error("Choose the employee this device ID belongs to.");
  }
  // The person must be a member of this department, read now.
  const members = await loadTerminalMembers(checked.accessToken, departmentId);
  if (!members.ok) {
    return error(
      members.reason === "unavailable"
        ? UNAVAILABLE
        : "You cannot link device IDs in this department."
    );
  }
  if (!members.value.some((member) => member.user_id === userId)) {
    return error("Choose the employee this device ID belongs to.");
  }
  const outcome = await addTerminalUser(checked.accessToken, {
    department_id: departmentId,
    device_user_id: deviceId,
    user_id: userId,
  });
  if (!outcome.ok) {
    return failure(outcome, "The device ID was not linked. Try again.");
  }
  revalidatePath(`/${orgSlug}/terminal`);
  return {
    status: "done",
    message: `Linked device ID ${outcome.value.device_user_id} to ${outcome.value.employee_name}. Press Decide again to place their held punches.`,
  };
}

/** Remove a device-ID link. The link must be one of this department's own. */
export async function removeLinkAction(
  orgSlug: string,
  departmentId: string,
  _previous: TerminalState,
  data: FormData
): Promise<TerminalState> {
  const checked = await check(orgSlug, departmentId, data);
  if (!checked.ok) {
    return checked.state;
  }
  const raw = data.get("terminal_user_id");
  const id = typeof raw === "string" ? raw : "";
  const users = await loadTerminalUsers(checked.accessToken, departmentId);
  if (!users.ok) {
    return error(
      users.reason === "unavailable"
        ? UNAVAILABLE
        : "You cannot remove links in this department."
    );
  }
  const mapping = users.value.data.find((user) => user.id === id);
  if (!mapping) {
    return error("This link no longer exists. The list has been refreshed.");
  }
  const outcome = await removeTerminalUser(checked.accessToken, mapping.id);
  if (!outcome.ok) {
    return failure(outcome, "The link was not removed. Try again.");
  }
  revalidatePath(`/${orgSlug}/terminal`);
  return {
    status: "done",
    message: `Removed device ID ${mapping.device_user_id} from ${mapping.employee_name}.`,
  };
}
