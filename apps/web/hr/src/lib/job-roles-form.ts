import type {
  JobImportJob,
  JobRole,
  JobRolesConfirm,
  JobRolesInput,
  JobRolesPlan,
  JobRolesPublic,
} from "@barrelsgd/api-client";

export type JobInput = JobRolesInput;
export type ConfirmInput = JobRolesConfirm;

function all(data: FormData, key: string): string[] {
  return [
    ...new Set(
      data.getAll(key).filter((value): value is string => value !== "")
    ),
  ];
}

function one(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
}

/** The chosen jobs of the import form. */
export function parseCodes(data: FormData): string[] {
  return all(data, "job");
}

/** A job to add and the jobs here that may be the same one, as one value of a form. */
export function askedValue(job: JobImportJob): string {
  return JSON.stringify([
    job.code,
    ...job.maybe_same.map((item) => item.code).sort(),
  ]);
}

/**
 * Whether the page asked about every job that may be the same as a ticked one. A job
 * added under another code since then would otherwise be added a second time.
 */
export function askedAll(
  data: FormData,
  codes: string[],
  missing: JobImportJob[]
): boolean {
  const asked = new Set(all(data, "asked"));
  return missing.every(
    (job) => !codes.includes(job.code) || asked.has(askedValue(job))
  );
}

/** One job's list as the form shows it. */
export function parseJobForm(data: FormData): JobInput {
  const ask = new Set(all(data, "ask"));
  return {
    includes_grade_ids: all(data, "includes"),
    membership_role_keys: all(data, "member"),
    revision: one(data, "revision") || null,
    roles: all(data, "role").map((role_id) => ({
      ask_first: ask.has(role_id),
      role_id,
    })),
  };
}

/** The roles that were chosen for one person. */
export function parseConfirmForm(data: FormData): ConfirmInput {
  return {
    add_role_ids: all(data, "add"),
    grade_id: one(data, "grade"),
    remove_assignment_ids: all(data, "remove"),
    revision: one(data, "revision"),
  };
}

/** Never ticked in advance for a person, whatever the list says. */
export function alwaysAsked(role: JobRole): boolean {
  return role.high_risk || Boolean(role.wider_than_department);
}

/**
 * The roles to add in two groups. A role that takes the place of a wider one which is
 * proposed to end is ticked like that end, or the person would lose it altogether.
 */
export function splitPlan(plan: JobRolesPlan): {
  separate: JobRole[];
  usual: JobRole[];
} {
  const narrower = new Set((plan.remove ?? []).map((role) => role.role_id));
  const usual: JobRole[] = [];
  const separate: JobRole[] = [];
  for (const role of plan.add ?? []) {
    (role.ask_first && !narrower.has(role.role_id) ? separate : usual).push(
      role
    );
  }
  return { separate, usual };
}

/** How many roles a job gives in all, in words. */
export function jobSummary(job: JobRolesPublic): string {
  const count =
    job.roles.length +
    (job.included_roles ?? []).length +
    job.membership_roles.length +
    (job.included_membership_roles ?? []).length;
  if (count === 0) {
    return "Ordinary staff access only";
  }
  return count === 1 ? "1 role" : `${count} roles`;
}

/** What a confirmation did, in words. */
export function confirmedMessage(added: string[], removed: string[]): string {
  const parts = [
    added.length > 0 ? `given ${added.join(", ")}` : "",
    removed.length > 0 ? `taken away ${removed.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `Saved: ${parts.join("; ")}.` : "Nothing changed.";
}
