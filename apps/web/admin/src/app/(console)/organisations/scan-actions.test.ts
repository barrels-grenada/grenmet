import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  addScanMember: vi.fn(),
  setScanAccess: vi.fn(),
}));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));

vi.mock("@/lib/api", () => api);
vi.mock("@/lib/report-error", () => report);
vi.mock("@/lib/staff-gate", () => gate);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const { addScanMemberAction, setScanAccessAction } = await import(
  "./scan-actions"
);

const REASON = "Rehearsal staff for the 14 Dec event";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function redirected(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("REDIRECT:")) {
      return error.message.slice("REDIRECT:".length);
    }
    throw error;
  }
  throw new Error("expected a redirect");
}

const addForm = (extra: Record<string, string> = {}) =>
  form({
    organisation_id: "org_1",
    user: "ann@example.gd",
    access: "organiser",
    reason: REASON,
    ...extra,
  });

const setForm = (extra: Record<string, string> = {}) =>
  form({
    organisation_id: "org_1",
    membership_id: "mem_1",
    access: "gate_lead",
    reason: REASON,
    ...extra,
  });

describe("scan actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.requireGate.mockResolvedValue({
      status: "staff",
      accessToken: "tok",
      email: "me@barrels.gd",
    });
  });

  it("adds a person and redirects with a fixed notice", async () => {
    api.addScanMember.mockResolvedValue({});
    const url = await redirected(addScanMemberAction(addForm()));
    expect(api.addScanMember).toHaveBeenCalledWith("tok", "org_1", {
      email: "ann@example.gd",
      access: "organiser",
      reason: REASON,
    });
    expect(url).toBe("/organisations/org_1?notice=scan-added#scan-heading");
  });

  it("changes access for a membership", async () => {
    api.setScanAccess.mockResolvedValue({});
    const url = await redirected(setScanAccessAction(setForm()));
    expect(api.setScanAccess).toHaveBeenCalledWith("tok", "org_1", "mem_1", {
      access: "gate_lead",
      reason: REASON,
    });
    expect(url).toContain("notice=scan-changed");
  });

  it("does not call the API for invalid input", async () => {
    const url = await redirected(
      addScanMemberAction(addForm({ reason: "short" }))
    );
    expect(url).toContain("notice=scan-invalid");
    expect(api.addScanMember).not.toHaveBeenCalled();
    const bad = await redirected(
      setScanAccessAction(setForm({ membership_id: "../x" }))
    );
    expect(bad).toContain("notice=scan-invalid");
    expect(api.setScanAccess).not.toHaveBeenCalled();
  });

  it("says plainly when the person has no account, without reporting", async () => {
    api.addScanMember.mockRejectedValue(
      new AuthApiError(404, "Account not found")
    );
    const url = await redirected(addScanMemberAction(addForm()));
    expect(url).toContain("notice=scan-no-account");
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure", async () => {
    api.setScanAccess.mockRejectedValue(new AuthApiError(500, "boom"));
    const url = await redirected(setScanAccessAction(setForm()));
    expect(url).toContain("notice=scan-failed");
    expect(report.reportError).toHaveBeenCalled();
  });

  it("sends a signed-out caller to sign in", async () => {
    api.setScanAccess.mockRejectedValue(new AuthApiError(401, "expired"));
    expect(await redirected(setScanAccessAction(setForm()))).toBe(
      "/signin?sign_in=expired"
    );
  });
});
