import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadApprovalPolicies } from "@/lib/hr-setup-policies";
import SetupPoliciesPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup-policies", () => ({ loadApprovalPolicies: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("./actions", () => ({ savePolicyAction: vi.fn() }));

const OPERATIONS = /Operations/u;
const LEAVE = /Leave requests/u;
const RAW_KEY = /hr:gaa-ops/u;
const OWN = /own requests/iu;
const DISTINCT = /different person at each stage/iu;
const SAVE = /Save/u;
const ADMINS = /set up by HR administrators/iu;
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};

function props(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations)
    .mockReset()
    .mockResolvedValue({ ok: true, organisations: [GAA] });
  vi.mocked(loadSetupDepartments)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      departments: [{ id: "gaa-ops", name: "Operations" }] as never,
    });
  vi.mocked(loadApprovalPolicies)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      policies: [
        {
          key: "hr:gaa-ops:LEAVE_REQUEST",
          allow_self_approval: true,
          require_distinct_approvers: true,
        },
      ],
    });
});

describe("approval policies (/<orgSlug>/setup/policies)", () => {
  it("shows each policy by department and request kind with its flags", async () => {
    render(await SetupPoliciesPage(props("gaa")));
    expect(
      screen.getByRole("heading", { level: 2, name: OPERATIONS })
    ).toBeTruthy();
    expect(screen.getByText(LEAVE)).toBeTruthy();
    expect(screen.queryByText(RAW_KEY)).toBeNull();
    const self = screen.getByRole("checkbox", {
      name: OWN,
    }) as HTMLInputElement;
    expect(self.checked).toBe(true);
    const distinct = screen.getByRole("checkbox", {
      name: DISTINCT,
    }) as HTMLInputElement;
    expect(distinct.checked).toBe(true);
    expect(screen.getByRole("button", { name: SAVE })).toBeTruthy();
  });

  it("says plainly when the person may not read policies", async () => {
    vi.mocked(loadApprovalPolicies).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupPoliciesPage(props("gaa")));
    expect(screen.getByText(ADMINS)).toBeTruthy();
    expect(screen.queryByRole("button", { name: SAVE })).toBeNull();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadApprovalPolicies).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await SetupPoliciesPage(props("gaa")));
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("shows no access for an organisation outside the person's list", async () => {
    render(await SetupPoliciesPage(props("other")));
    expect(loadApprovalPolicies).not.toHaveBeenCalled();
  });
});
