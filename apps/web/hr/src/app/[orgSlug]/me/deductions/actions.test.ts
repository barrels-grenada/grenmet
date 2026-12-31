import { beforeEach, expect, it, vi } from "vitest";
import { confirmMyDeduction } from "@/lib/hr-my-deductions";
import { confirmDeductionAction } from "./actions";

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
  resolveOrganisationAccess: vi.fn(async (_token: string, slug: string) =>
    slug === "gaa"
      ? { organisation: { id: "org-1", slug: "gaa" }, state: "granted" }
      : { state: "not-granted" }
  ),
}));
vi.mock("@/lib/hr-my-deductions", () => ({ confirmMyDeduction: vi.fn() }));

const ID = "44444444-4444-4444-8444-444444444444";

function confirm(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    deduction_id: ID,
    org_slug: "gaa",
    page_account: "me",
    ...values,
  })) {
    data.set(key, value);
  }
  return confirmDeductionAction({ message: "", status: "idle" }, data);
}

beforeEach(() => {
  vi.mocked(confirmMyDeduction).mockReset().mockResolvedValue({
    ok: true,
    value: [],
  });
});

it("confirms the deduction and shows the list again", async () => {
  await expect(confirm()).rejects.toThrow(
    "to /gaa/me/deductions?done=confirmed"
  );
  expect(confirmMyDeduction).toHaveBeenCalledWith("tok-1", ID);
});

it("sends nothing for another organisation, another account or a wrong id", async () => {
  for (const [key, value] of [
    ["org_slug", "other"],
    ["page_account", "somebody-else"],
    ["deduction_id", "../rates"],
  ] as const) {
    expect((await confirm({ [key]: value })).status).toBe("error");
  }
  expect(confirmMyDeduction).not.toHaveBeenCalled();
});

it("shows why the API refused", async () => {
  vi.mocked(confirmMyDeduction).mockResolvedValue({
    message: "HR must record your signed authorisation before you confirm",
    ok: false,
    reason: "refused",
  });
  expect((await confirm()).message).toContain("signed authorisation");
});
