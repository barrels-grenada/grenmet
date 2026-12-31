import { beforeEach, expect, it, vi } from "vitest";
import { findParking, issueDecal } from "@/lib/hr-parking";
import { loadRosterDepartments } from "@/lib/hr-roster";
import { issueDecalAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`to ${to}`);
  }),
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "org-1", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-roster", () => ({ loadRosterDepartments: vi.fn() }));
vi.mock("@/lib/hr-parking", () => ({
  findParking: vi.fn(),
  issueDecal: vi.fn(),
}));

const PERMIT = "44444444-4444-4444-8444-444444444444";

function issue(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    decal: " D-9 ",
    department_id: "met",
    org_slug: "gaa",
    page: "2",
    page_account: "me",
    permit_id: PERMIT,
    recipient: "",
    valid_from: "2027-01-01",
    valid_to: "2027-12-31",
    ...values,
  })) {
    data.set(key, value);
  }
  return issueDecalAction({ message: "", status: "idle" }, data);
}

function holds(overrides: Record<string, unknown> = {}) {
  vi.mocked(findParking).mockResolvedValue({
    ok: true,
    value: { issued_at: null, status: "APPROVED", ...overrides } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  holds();
  vi.mocked(loadRosterDepartments).mockResolvedValue({
    ok: true,
    value: [{ id: "met" }] as never,
  });
  vi.mocked(issueDecal).mockResolvedValue({ ok: true, value: {} as never });
});

it("records the decal and goes back to the same page of the department", async () => {
  await expect(issue()).rejects.toThrow(
    "to /gaa/parking?department=met&done=issued&page=2"
  );
  expect(findParking).toHaveBeenCalledWith("tok-1", PERMIT, "met");
  expect(issueDecal).toHaveBeenCalledWith("tok-1", PERMIT, {
    decal_number: "D-9",
    received_by: null,
    valid_from: "2027-01-01",
    valid_to: "2027-12-31",
  });
});

it.each([
  [{ decal: " " }, "Enter the number"],
  [{ valid_to: "" }, "first and last day"],
  [{ valid_to: "2026-12-31" }, "last day is before"],
  [{ department_id: "other-org" }, "cannot give out"],
  [{ permit_id: "x" }, "cannot give out"],
])("refuses %o and keeps what was typed", async (values, message) => {
  const state = await issue({ recipient: "Ana", ...values });
  expect(state.message).toContain(message);
  expect(state.values?.recipient).toBe("Ana");
  expect(issueDecal).not.toHaveBeenCalled();
});

it.each([{ status: "SUBMITTED" }, { issued_at: "2026-12-01T00:00:00Z" }])(
  "does not record one for %o",
  async (overrides) => {
    holds(overrides);
    expect((await issue()).message).toContain("does not wait");
    expect(issueDecal).not.toHaveBeenCalled();
  }
);

it("passes on the API's own sentence", async () => {
  vi.mocked(issueDecal).mockResolvedValue({
    message: "This decal has already been issued",
    ok: false,
    reason: "refused",
  });
  expect((await issue()).message).toBe("This decal has already been issued");
});
