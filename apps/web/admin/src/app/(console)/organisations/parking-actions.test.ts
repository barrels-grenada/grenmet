import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  addParkingMember: vi.fn(),
  setParkingAccess: vi.fn(),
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

const { addParkingMemberAction, setParkingAccessAction } = await import(
  "./parking-actions"
);

const REASON = "Works in the car parks from January";
const ACCOUNT = "0b8f6f0e-6a53-4a0e-9a9b-3f1f2c5d7e11";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function redirected(run: Promise<unknown>): Promise<string> {
  const error: unknown = await run.catch((caught: unknown) => caught);
  if (error instanceof Error && error.message.startsWith("REDIRECT:")) {
    return error.message.slice("REDIRECT:".length);
  }
  throw error ?? new Error("expected a redirect");
}

const add = (extra: Record<string, string> = {}) =>
  redirected(
    addParkingMemberAction(
      form({
        organisation_id: "org_1",
        user: " ann@example.gd ",
        access: "attendant",
        reason: REASON,
        ...extra,
      })
    )
  );
const change = (extra: Record<string, string> = {}) =>
  redirected(
    setParkingAccessAction(
      form({
        organisation_id: "org_1",
        membership_id: "mem_1",
        access: "none",
        reason: REASON,
        ...extra,
      })
    )
  );
const page = (notice: string) =>
  `/organisations/org_1?notice=${notice}#parking-heading`;

beforeEach(() => {
  vi.resetAllMocks();
  gate.requireGate.mockResolvedValue({ status: "staff", accessToken: "tok" });
  api.addParkingMember.mockResolvedValue({ can_sign_in: true });
});

describe("parking actions", () => {
  it("adds a person by email or by account id", async () => {
    expect(await add()).toBe(page("parking-added"));
    expect(api.addParkingMember).toHaveBeenLastCalledWith("tok", "org_1", {
      email: "ann@example.gd",
      access: "attendant",
      reason: REASON,
    });
    await add({ user: ACCOUNT, access: "manager" });
    expect(api.addParkingMember).toHaveBeenLastCalledWith("tok", "org_1", {
      user_id: ACCOUNT,
      access: "manager",
      reason: REASON,
    });
  });

  it("does not promise a sign-in that the account does not have", async () => {
    api.addParkingMember.mockResolvedValue({ can_sign_in: false });
    expect(await add()).toBe(page("parking-added-no-sign-in"));
  });

  it("comes back to the page of the list the member is on", async () => {
    const third = "&parking_page=3#parking-heading";
    expect(await change({ parking_page: "3" })).toContain(third);
    expect(await change({ parking_page: "3", access: "x" })).toContain(third);
    expect(await change({ parking_page: "-1" })).toBe(page("parking-changed"));
  });

  it("changes what a member may do", async () => {
    expect(await change()).toBe(page("parking-changed"));
    expect(api.setParkingAccess).toHaveBeenCalledWith("tok", "org_1", "mem_1", {
      access: "none",
      reason: REASON,
    });
  });

  it("sends nothing that the form does not offer", async () => {
    for (const run of [
      add({ access: "none" }),
      add({ user: "no email" }),
      add({ reason: "short" }),
      change({ access: "owner" }),
      change({ membership_id: "../x" }),
    ]) {
      expect(await run).toBe(page("parking-invalid"));
    }
    expect(api.addParkingMember).not.toHaveBeenCalled();
    expect(api.setParkingAccess).not.toHaveBeenCalled();
  });

  it("does nothing for somebody who is not staff", async () => {
    gate.requireGate.mockResolvedValue({ status: "forbidden" });
    expect(await change()).toBe("/");
    expect(api.setParkingAccess).not.toHaveBeenCalled();
  });

  it.each([
    [403, "superuser_mfa_required: two steps", "parking-mfa"],
    [403, "email_verification_required: verify first", "parking-unverified"],
    [404, "Account not found", "parking-no-account"],
    [404, "Organisation not found", "parking-missing"],
    [409, "Turn on Parking for this organisation first", "parking-off"],
    [409, "This organisation is suspended.", "parking-suspended"],
    [409, "Owners and admins can do everything", "parking-owner"],
    [409, "Inactive accounts cannot be added", "parking-inactive"],
    [409, "That person is already a member", "parking-already"],
    [409, "Roles changed at the same time; try again", "parking-busy"],
    [422, "value is not valid", "parking-invalid"],
    [429, "Too many requests", "parking-throttled"],
  ])("explains a %i (%s) and reports nothing", async (status, text, notice) => {
    api.addParkingMember.mockRejectedValue(new AuthApiError(status, text));
    expect(await add()).toBe(page(notice));
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports what nobody expected and claims nothing", async () => {
    api.setParkingAccess.mockRejectedValue(new AuthApiError(500, "boom"));
    expect(await change()).toBe(page("parking-failed"));
    expect(report.reportError).toHaveBeenCalledOnce();
  });

  it("sends a signed-out person to sign in", async () => {
    api.setParkingAccess.mockRejectedValue(new AuthApiError(401, "expired"));
    expect(await change()).toBe("/signin?sign_in=expired");
  });
});
