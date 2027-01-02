import { revalidatePath } from "next/cache";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadStaffRecord } from "@/lib/hr-staff";
import { endRole, giveRole, loadRolesOfPerson } from "@/lib/hr-staff-access";
import { endGrant, giveGrant, loadGrantsOfPerson } from "@/lib/hr-staff-grants";
import { confirmStepUp } from "@/lib/hr-step-up";
import { JOB_ROLES_IDLE } from "@/lib/job-roles-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { changeAccessAction } from "./actions";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
}));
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
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({ loadStaffRecord: vi.fn() }));
vi.mock("@/lib/hr-staff-access", () => ({
  endRole: vi.fn(),
  giveRole: vi.fn(),
  loadRolesOfPerson: vi.fn(),
}));
vi.mock("@/lib/hr-staff-grants", () => ({
  endGrant: vi.fn(),
  giveGrant: vi.fn(),
  loadGrantsOfPerson: vi.fn(),
}));
vi.mock("@/lib/hr-step-up", async (original) => ({
  ...(await original()),
  confirmStepUp: vi.fn(),
}));

const ORG = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const PARTLY = /^Only 1 of 2 changes were saved\./u;
const OK = { ok: true as const, value: null };

function form(entries: [string, string][]) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

const save = (entries: [string, string][], userId = "ada") =>
  changeAccessAction("gaa", userId, JOB_ROLES_IDLE, form(entries));

const superuser = (value: boolean) =>
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    ok: true,
    superuser: value,
  } as never);

const person = (userId: string) =>
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: { user_id: userId } as never,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveOrganisationAccess).mockResolvedValue({
    organisation: ORG,
    organisations: [ORG],
    state: "granted",
  });
  superuser(true);
  person("ada");
  vi.mocked(loadRolesOfPerson).mockResolvedValue({
    ok: true,
    value: {
      assignments: [
        { id: "a-1", organisation_id: "org-1", role_id: "r-old" },
        { id: "a-2", organisation_id: "org-1", role_id: "r-staff" },
        { id: "a-3", organisation_id: "org-2", role_id: "r-old" },
      ] as never,
      roles: [
        { id: "r-old", name: "hr-recorder" },
        { id: "r-new", name: "gms-lead" },
        { id: "r-staff", name: "staff" },
        { id: "r-con", name: "console-admin" },
      ] as never,
    },
  });
  vi.mocked(endRole).mockResolvedValue(OK);
  vi.mocked(giveRole).mockResolvedValue(OK);
  vi.mocked(giveGrant).mockResolvedValue(OK);
  vi.mocked(endGrant).mockResolvedValue({ ok: true, value: 2 });
  vi.mocked(loadGrantsOfPerson).mockResolvedValue({
    ok: false,
    reason: "not-granted",
  });
  vi.mocked(confirmStepUp).mockResolvedValue("verified");
});

const refusedWithoutWriting = async (entries: [string, string][]) => {
  const answer = await save(entries);
  expect(answer.status).toBe("error");
  expect(endRole).not.toHaveBeenCalled();
  expect(giveRole).not.toHaveBeenCalled();
};

it("ends roles before it gives them, after checking the code", async () => {
  const answer = await save([
    ["give", "r-new"],
    ["take", "a-1"],
    ["code", "123456"],
  ]);
  expect(answer).toMatchObject({ status: "done", message: "Saved 2 changes." });
  expect(giveRole).toHaveBeenCalledWith(
    "tok-1",
    { departmentId: null, organisationId: "org-1", userId: "ada" },
    { roleId: "r-new", scope: "SELF", until: null }
  );
  const order = (write: typeof endRole | typeof giveRole) =>
    vi.mocked(write).mock.invocationCallOrder[0] ?? 0;
  expect(order(endRole)).toBeLessThan(order(giveRole));
});

it("changes nothing for somebody who is not a superuser", async () => {
  superuser(false);
  await refusedWithoutWriting([["give", "r-new"]]);
});

it("changes nothing on the signed-in person's own account", async () => {
  person("signed-in");
  await refusedWithoutWriting([["give", "r-new"]]);
});

it.each([
  ["a console role", "give", "r-con"],
  ["a role already held", "give", "r-old"],
  ["the staff role", "take", "a-2"],
  ["another organisation's assignment", "take", "a-3"],
])("refuses %s put into the form", async (_what, name, value) => {
  await refusedWithoutWriting([[name, value]]);
});

it("says how far it got when a later change fails", async () => {
  vi.mocked(giveRole).mockResolvedValue({ ok: false, reason: "step-up" });
  const answer = await save([
    ["take", "a-1"],
    ["give", "r-new"],
  ]);
  expect(answer.status).toBe("error");
  expect(answer.message).toMatch(PARTLY);
  expect(revalidatePath).toHaveBeenCalledWith("/gaa/staff", "layout");
});

const owner = () =>
  vi.mocked(loadGrantsOfPerson).mockResolvedValue({
    ok: true,
    value: {
      member: true,
      membershipId: "m-1",
      bundles: [
        { role_key: "passes-desk", grantable: true, product: "passes" },
        { role_key: "tenancies-viewer", grantable: true, product: "tenancies" },
        { role_key: "locked", grantable: false, product: "passes" },
      ] as never,
      grants: [{ id: "g-1", role_key: "passes-desk" }] as never,
    },
  });

it("lets an owner who is no superuser change organisation roles only", async () => {
  superuser(false);
  owner();
  const answer = await save([
    ["grant", "tenancies-viewer"],
    ["ungrant", "g-1"],
  ]);
  expect(answer.message).toBe(
    "Saved 2 changes. 2 roles that rested on a removed one ended too."
  );
  expect(giveGrant).toHaveBeenCalledWith(
    "tok-1",
    { membershipId: "m-1", organisationId: "org-1" },
    { roleKey: "tenancies-viewer", until: null }
  );
  expect(loadRolesOfPerson).not.toHaveBeenCalled();
  await refusedWithoutWriting([["give", "r-new"]]);
});

it.each([
  ["a role the owner may not give", "grant", "locked"],
  ["a grant that is not this person's", "ungrant", "g-other"],
])("refuses %s put into the form", async (_what, name, value) => {
  owner();
  const answer = await save([[name, value]]);
  expect(answer.status).toBe("error");
  expect(giveGrant).not.toHaveBeenCalled();
  expect(endGrant).not.toHaveBeenCalled();
});

it("changes nothing for a person still waiting for approval", async () => {
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: { registration_pending: true, user_id: "ada" } as never,
  });
  await refusedWithoutWriting([["give", "r-new"]]);
});

it("gives a department role in the shown department, and in no other", async () => {
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: { department_id: "ops", user_id: "ada" } as never,
  });
  const choose = (shown: string): [string, string][] => [
    ["give", "r-new"],
    ["scope:r-new", "DEPARTMENT"],
    ["take", "a-1"],
    ["department", shown],
  ];
  await refusedWithoutWriting(choose("finance"));
  expect((await save(choose("ops"))).status).toBe("done");
  expect(giveRole).toHaveBeenCalledWith(
    "tok-1",
    { departmentId: "ops", organisationId: "org-1", userId: "ada" },
    { roleId: "r-new", scope: "DEPARTMENT", until: null }
  );
});
