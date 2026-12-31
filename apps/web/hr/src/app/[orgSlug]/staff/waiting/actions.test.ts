import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { beforeEach, expect, it, vi } from "vitest";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { addStaffMember } from "@/lib/hr-staff-add";
import { loadWaitingAccounts } from "@/lib/hr-staff-manage";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { addWaitingAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "org-1", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-staff", () => ({ loadOrganisationGrades: vi.fn() }));
vi.mock("@/lib/hr-staff-add", () => ({ addStaffMember: vi.fn() }));
vi.mock("@/lib/hr-staff-manage", () => ({ loadWaitingAccounts: vi.fn() }));

const NOT_WAITING = /not waiting any more/u;

function send(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return addWaitingAction("gaa", SETUP_FORM_IDLE, data);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadWaitingAccounts).mockResolvedValue({
    ok: true,
    value: [
      { email: "new@example.com", user_id: "u-9", version: "v1" },
    ] as never,
  });
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    grades: [{ department_id: "ops", id: "g-1", is_active: true }] as never,
    ok: true,
  });
  vi.mocked(addStaffMember).mockResolvedValue({
    ok: true,
    result: { message: "Approved." } as never,
  });
});

it("adds the account that is waiting, and opens its record", async () => {
  await send({ grade: "g-1", person: "u-9", version: "v1" });
  expect(addStaffMember).toHaveBeenCalledWith(
    "tok-1",
    expect.objectContaining({
      email: "new@example.com",
      expectedUserId: "u-9",
      expectedVersion: "v1",
      organisationId: "org-1",
    })
  );
  expect(redirect).toHaveBeenCalledWith("/gaa/staff/u-9");
});

it("adds nobody who is not waiting, without a grade or without the right", async () => {
  expect((await send({ grade: "g-1", person: "other" })).message).toMatch(
    NOT_WAITING
  );
  // Reading the list again would take the account, and this answer with it, off the page.
  expect(revalidatePath).not.toHaveBeenCalled();
  expect((await send({ person: "u-9", version: "v1" })).status).toBe("error");
  vi.mocked(loadWaitingAccounts).mockResolvedValue({
    ok: false,
    reason: "not-granted",
  });
  expect(
    (await send({ grade: "g-1", person: "u-9", version: "v1" })).status
  ).toBe("error");
  expect(addStaffMember).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
});

it("stays on the page when the API refuses", async () => {
  vi.mocked(addStaffMember).mockResolvedValue({
    message: "Changed since.",
    ok: false,
    reason: "refused",
  });
  expect(await send({ grade: "g-1", person: "u-9", version: "v1" })).toEqual({
    message: "Changed since.",
    status: "error",
  });
  // The row, and this answer with it, stays until the page is loaded again.
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
});

it("adds nobody from a page that is older than the account", async () => {
  const state = await send({ grade: "g-1", person: "u-9", version: "v0" });
  expect(state.message).toContain("changed since the page was opened");
  expect(addStaffMember).not.toHaveBeenCalled();
});
