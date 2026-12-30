import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ADR-0070 section 3, access rule: every superuser write that grants or removes
// access answers 403 step_up_required without a fresh code. Each action sends the
// person back to the same page with the step-up notice (where the code form is),
// never reports it and never retries it.

const api = vi.hoisted(() => ({
  addOrganisationMember: vi.fn(),
  addParkingMember: vi.fn(),
  addPrintixMember: vi.fn(),
  decideVerification: vi.fn(),
  removeOrganisationMember: vi.fn(),
  setAppEntitlement: vi.fn(),
  setParkingAccess: vi.fn(),
  setPrintixAccess: vi.fn(),
  updateOrganisation: vi.fn(),
  updateOrganisationMember: vi.fn(),
}));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));

vi.mock("@/lib/api", () => api);
vi.mock("@/lib/report-error", () => report);
vi.mock("@/lib/staff-gate", () => ({
  requireGate: () =>
    Promise.resolve({ status: "staff", accessToken: "tok", email: "s@x.gd" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const organisation = await import("./actions");
const members = await import("./member-actions");
const parking = await import("./parking-actions");
const printix = await import("./printix-actions");

const ORG = "22222222-2222-4222-8222-222222222222";
const MEMBERSHIP = "33333333-3333-4333-8333-333333333333";
const REASON = "Checked with the business";
const STEP_UP_URL = `/organisations/${ORG}?notice=step-up-required`;

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  data.set("organisation_id", ORG);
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

const refusal = () =>
  new AuthApiError(
    403,
    "Enter a current authenticator code",
    [],
    "step_up_required"
  );

const CASES: readonly [
  string,
  () => Promise<unknown>,
  ReturnType<typeof vi.fn>,
][] = [
  [
    "app entitlement",
    () =>
      organisation.setAppAction(form({ app_key: "bookings", enabled: "true" })),
    api.setAppEntitlement,
  ],
  [
    "suspend",
    () => organisation.setStatusAction(form({ status: "suspended" })),
    api.updateOrganisation,
  ],
  [
    "verify",
    () => organisation.verifyAction(form({ reason: REASON })),
    api.decideVerification,
  ],
  [
    "unverify",
    () => organisation.unverifyAction(form({ reason: REASON })),
    api.decideVerification,
  ],
  [
    "member add",
    () =>
      members.addMemberAction(
        form({ user: "ann@example.gd", role: "member", reason: REASON })
      ),
    api.addOrganisationMember,
  ],
  [
    "member role change",
    () =>
      members.changeMemberRoleAction(
        form({ membership_id: MEMBERSHIP, role: "admin", reason: REASON })
      ),
    api.updateOrganisationMember,
  ],
  [
    "member remove",
    () =>
      members.removeMemberAction(
        form({ membership_id: MEMBERSHIP, reason: REASON })
      ),
    api.removeOrganisationMember,
  ],
  [
    "parking add",
    () =>
      parking.addParkingMemberAction(
        form({ user: "ann@example.gd", access: "attendant", reason: REASON })
      ),
    api.addParkingMember,
  ],
  [
    "parking access",
    () =>
      parking.setParkingAccessAction(
        form({
          membership_id: MEMBERSHIP,
          access: "manager",
          reason: REASON,
        })
      ),
    api.setParkingAccess,
  ],
  [
    "printix add",
    () =>
      printix.addPrintixMemberAction(
        form({ user: "ann@example.gd", access: "organiser", reason: REASON })
      ),
    api.addPrintixMember,
  ],
  [
    "printix access",
    () =>
      printix.setPrintixAccessAction(
        form({
          membership_id: MEMBERSHIP,
          access: "gate_lead",
          reason: REASON,
        })
      ),
    api.setPrintixAccess,
  ],
];

describe("organisation grants under step-up (ADR-0070)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(CASES)(
    "%s: a step_up_required 403 redirects to the step-up form once",
    async (_name, run, call) => {
      call.mockRejectedValue(refusal());
      expect(await redirected(run())).toBe(STEP_UP_URL);
      expect(call).toHaveBeenCalledOnce();
      expect(report.reportError).not.toHaveBeenCalled();
    }
  );

  it("still maps another 403 to its usual notice, not the step-up form", async () => {
    api.setAppEntitlement.mockRejectedValue(
      new AuthApiError(403, "Forbidden", [], "forbidden")
    );
    const url = await redirected(
      organisation.setAppAction(form({ app_key: "bookings", enabled: "true" }))
    );
    expect(url).not.toContain("step-up-required");
  });
});
