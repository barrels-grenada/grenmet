import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadEffectiveAccess, loadOrganisations } from "./load-payroll";
import { resolvePayrollScope } from "./payroll-scope";

vi.mock("server-only", () => ({}));
vi.mock("./load-payroll", () => ({
  loadEffectiveAccess: vi.fn(),
  loadOrganisations: vi.fn(),
  payrollSecurityUrl: () => "https://auth.example/security",
}));

const org = (id: string) => ({ id, code: id, name: `Synthetic ${id}` });
const ACCESS = { canReadAmounts: false };

function organisations(...ids: string[]) {
  vi.mocked(loadOrganisations).mockResolvedValue({
    state: "ready",
    data: ids.map(org),
  });
}

beforeEach(() => {
  vi.mocked(loadEffectiveAccess)
    .mockClear()
    .mockResolvedValue({ access: ACCESS, keys: {} } as never);
});

describe("resolvePayrollScope", () => {
  it.each(["forbidden", "mfa", "step_up", "not_found"] as const)(
    "gives no scope when the organisation read is %s",
    async (state) => {
      vi.mocked(loadOrganisations).mockResolvedValue({ state });
      expect(await resolvePayrollScope("org-a")).toEqual({ state: "none" });
      expect(loadEffectiveAccess).not.toHaveBeenCalled();
    }
  );

  it("gives no scope when the person has no organisation", async () => {
    organisations();
    expect(await resolvePayrollScope(undefined)).toEqual({ state: "none" });
  });

  it("uses the only organisation, ignoring one the person does not have", async () => {
    organisations("org-a");
    expect(await resolvePayrollScope("org-other")).toEqual({
      state: "ready",
      organisationId: "org-a",
      access: ACCESS,
      securityUrl: "https://auth.example/security",
    });
  });

  it("asks which organisation rather than opening one the person does not have", async () => {
    organisations("org-a", "org-b");
    expect(await resolvePayrollScope("org-other")).toEqual({
      state: "choose",
      organisations: [org("org-a"), org("org-b")],
    });
    expect(loadEffectiveAccess).not.toHaveBeenCalled();
  });

  it("uses the requested organisation when the person has it", async () => {
    organisations("org-a", "org-b");
    expect(await resolvePayrollScope("org-b")).toMatchObject({
      state: "ready",
      organisationId: "org-b",
    });
  });
});
