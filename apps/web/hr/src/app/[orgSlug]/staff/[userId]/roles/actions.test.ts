import { beforeEach, expect, it, vi } from "vitest";
import { confirmJobRoles } from "@/lib/hr-job-roles";
import { loadStaffRecord } from "@/lib/hr-staff";
import { JOB_ROLES_IDLE } from "@/lib/job-roles-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { confirmJobRolesAction } from "./actions";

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
vi.mock("@/lib/hr-staff", () => ({ loadStaffRecord: vi.fn() }));
vi.mock("@/lib/hr-job-roles", () => ({ confirmJobRoles: vi.fn() }));

const ORG = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const EMAIL = /has not confirmed their email address/u;

function form(entries: [string, string][]) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

const CHOSEN = form([
  ["grade", "SENIOR"],
  ["revision", "r1"],
  ["add", "role-1"],
  ["remove", "held-1"],
]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveOrganisationAccess).mockResolvedValue({
    organisation: ORG,
    organisations: [ORG],
    state: "granted",
  });
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: { user_id: "ada" } as never,
  });
  vi.mocked(confirmJobRoles).mockResolvedValue({
    ok: true,
    value: { added: ["Observer"], removed: ["Clerk"] },
  });
});

it("gives and takes away exactly what was ticked", async () => {
  const result = await confirmJobRolesAction(
    "gaa",
    "ada",
    JOB_ROLES_IDLE,
    CHOSEN
  );
  expect(loadStaffRecord).toHaveBeenCalledWith("tok-1", "org-1", "ada");
  expect(confirmJobRoles).toHaveBeenCalledExactlyOnceWith("tok-1", "ada", {
    add_role_ids: ["role-1"],
    grade_id: "SENIOR",
    remove_assignment_ids: ["held-1"],
    revision: "r1",
  });
  expect(result).toMatchObject({
    message: "Saved: given Observer; taken away Clerk.",
    status: "done",
  });
});

it("refuses a person of another organisation", async () => {
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: false,
    reason: "not-found",
  });
  const result = await confirmJobRolesAction(
    "gaa",
    "eve",
    JOB_ROLES_IDLE,
    CHOSEN
  );
  expect(result.status).toBe("error");
  expect(confirmJobRoles).not.toHaveBeenCalled();
});

it("sends nothing when nothing is ticked", async () => {
  const result = await confirmJobRolesAction(
    "gaa",
    "ada",
    JOB_ROLES_IDLE,
    form([["grade", "SENIOR"]])
  );
  expect(result.status).toBe("error");
  expect(confirmJobRoles).not.toHaveBeenCalled();
});

it("says in words that the email address must be confirmed first", async () => {
  vi.mocked(confirmJobRoles).mockResolvedValue({
    message: "email_verification_required: verify",
    ok: false,
    reason: "refused",
  });
  await expect(
    confirmJobRolesAction("gaa", "ada", JOB_ROLES_IDLE, CHOSEN)
  ).resolves.toMatchObject({ message: expect.stringMatching(EMAIL) });
});
