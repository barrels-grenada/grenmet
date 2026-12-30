import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  importJobs,
  loadJobImport,
  loadJobRoles,
  saveJobRoles,
  startJobRoles,
} from "@/lib/hr-job-roles";
import { JOB_ROLES_IDLE } from "@/lib/job-roles-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import {
  importJobsAction,
  saveJobRolesAction,
  startJobRolesAction,
} from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-job-roles", () => ({
  importJobs: vi.fn(),
  loadJobImport: vi.fn(),
  loadJobRoles: vi.fn(),
  saveJobRoles: vi.fn(),
  startJobRoles: vi.fn(),
}));

const ORG = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const DONE = { ok: true as const, value: { message: "Saved." } };

function form(entries: [string, string][]) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveOrganisationAccess).mockResolvedValue({
    organisation: ORG,
    organisations: [ORG],
    state: "granted",
  });
  vi.mocked(loadJobRoles).mockResolvedValue({
    ok: true,
    value: {
      choices: [],
      jobs: [{ grade_id: "SENIOR" }],
      membership_choices: [],
      starter_department_ids: ["gms"],
    } as never,
  });
  vi.mocked(loadJobImport).mockResolvedValue({
    ok: true,
    value: {
      departments: [{ department_id: "gms", missing: [] }],
      missing_departments: [],
    } as never,
  });
  for (const write of [saveJobRoles, startJobRoles, importJobs]) {
    vi.mocked(write).mockResolvedValue(DONE);
  }
});

const ACTIONS = [
  ["save", saveJobRolesAction, saveJobRoles, "grade", "SENIOR"],
  ["starter", startJobRolesAction, startJobRoles, "department", "gms"],
  ["import", importJobsAction, importJobs, "department", "gms"],
] as const;

describe.each(ACTIONS)("%s", (_name, action, write, field, own) => {
  it("writes for something of this organisation", async () => {
    const result = await action(
      "gaa",
      JOB_ROLES_IDLE,
      form([
        [field, own],
        ["job", "CODE"],
      ])
    );
    expect(result).toEqual({ attempt: 1, message: "Saved.", status: "done" });
    expect(vi.mocked(write).mock.calls[0]?.slice(0, 2)).toEqual(["tok-1", own]);
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("refuses a foreign id before any write", async () => {
    const result = await action(
      "gaa",
      JOB_ROLES_IDLE,
      form([
        [field, "foreign"],
        ["job", "CODE"],
      ])
    );
    expect(result.status).toBe("error");
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses an organisation that is not the person's", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      organisations: [],
      state: "not-granted",
    } as never);
    const result = await action("zzz", JOB_ROLES_IDLE, form([[field, own]]));
    expect(result.status).toBe("error");
    expect(loadJobRoles).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

it("reads the page again after a conflict, and says why", async () => {
  vi.mocked(saveJobRoles).mockResolvedValue({
    message: "The list changed.",
    ok: false,
    reason: "stale",
  });
  await expect(
    saveJobRolesAction("gaa", JOB_ROLES_IDLE, form([["grade", "SENIOR"]]))
  ).resolves.toMatchObject({ message: "The list changed.", status: "error" });
  expect(revalidatePath).toHaveBeenCalled();
});

it("adds nothing when no job is ticked", async () => {
  await importJobsAction("gaa", JOB_ROLES_IDLE, form([["department", "gms"]]));
  expect(importJobs).not.toHaveBeenCalled();
});

it("adds no job twice when somebody added it under another code meanwhile", async () => {
  vi.mocked(loadJobImport).mockResolvedValue({
    ok: true,
    value: {
      departments: [
        {
          department_id: "gms",
          missing: [
            { code: "MO", maybe_same: [{ code: "MET-OFF" }] },
            { code: "TECH", maybe_same: [] },
          ],
        },
      ],
      missing_departments: [],
    } as never,
  });
  const send = (job: string, asked: string) =>
    importJobsAction(
      "gaa",
      JOB_ROLES_IDLE,
      form([
        ["department", "gms"],
        ["job", job],
        ["asked", asked],
      ])
    );
  expect((await send("MO", '["MO"]')).message).toContain("Nothing was added");
  expect(importJobs).not.toHaveBeenCalled();
  expect(revalidatePath).toHaveBeenCalled();
  expect((await send("MO", '["MO","MET-OFF"]')).status).toBe("done");
  expect((await send("TECH", '["TECH"]')).status).toBe("done");
});
