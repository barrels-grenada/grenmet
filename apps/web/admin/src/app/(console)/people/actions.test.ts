import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  grantRoleLink: vi.fn(),
  listPeople: vi.fn(),
  listRoleAssignments: vi.fn(),
  readRole: vi.fn(),
  revokeRoleLink: vi.fn(),
  restoreClosedAccount: vi.fn(),
  revokeRoleAssignment: vi.fn(),
  report: vi.fn(),
  sectionGate: vi.fn(),
  revalidate: vi.fn(),
}));

vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@/lib/staff-gate", () => ({
  getSectionGate: mocks.sectionGate,
  requireGate: async () => ({
    status: "staff",
    accessToken: "staff-token",
    email: "ops@example.org",
    name: "Ops",
  }),
}));
vi.mock("@/lib/roles-api", () => ({
  getUser: mocks.getUser,
  grantRoleLink: mocks.grantRoleLink,
  listPeople: mocks.listPeople,
  listRoleAssignments: mocks.listRoleAssignments,
  readRole: mocks.readRole,
  restoreClosedAccount: mocks.restoreClosedAccount,
  revokeRoleLink: mocks.revokeRoleLink,
  revokeRoleAssignment: mocks.revokeRoleAssignment,
}));

import { EMPTY_RESTORE } from "@/lib/restore-account-form";
import {
  restoreAccountAction,
  revokeAssignmentAction,
  setPersonRoleAction,
} from "./actions";

const USER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ROLE_ID = "3f2b8c1e-9a4d-4e7f-8b2a-1c2d3e4f5a6b";
const CLOSURE_ID = "5b0c4f0a-3a55-4a0e-9a53-5b8d1f0e7c21";
const ASSIGNMENT_ID = "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function apiError(status: number, detail: string, code?: string): Error {
  return Object.assign(new Error("api"), { status, detail, code });
}

/** The person as read back after a change: `roleNames` is what the API merges. */
function readBack(options: {
  assignments?: { is_effective: boolean; role_id: string }[];
  roleNames?: string[];
  found?: boolean;
}) {
  mocks.listRoleAssignments.mockResolvedValue({
    count: options.assignments?.length ?? 0,
    data: options.assignments ?? [],
  });
  mocks.listPeople.mockResolvedValue({
    count: options.found === false ? 0 : 1,
    data:
      options.found === false
        ? []
        : [
            {
              email: "ada@example.org",
              role_names: options.roleNames ?? [],
            },
          ],
  });
}

describe("person role actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({ email: "ada@example.org" });
    mocks.readRole.mockResolvedValue({ id: ROLE_ID, name: "console-staff" });
    readBack({ roleNames: [] });
  });

  it("grants a plain role link with the grant client", async () => {
    mocks.grantRoleLink.mockResolvedValue({ granted: true });
    await expect(
      setPersonRoleAction(
        form({ user_id: USER_ID, role_id: ROLE_ID, intent: "grant" })
      )
    ).rejects.toThrow(`NEXT_REDIRECT /people/${USER_ID}?notice=role-granted`);
    expect(mocks.grantRoleLink).toHaveBeenCalledWith(
      "staff-token",
      USER_ID,
      ROLE_ID
    );
    expect(mocks.revokeRoleLink).not.toHaveBeenCalled();
  });

  it("reports a plain revoke as done only when the person reads back clear", async () => {
    mocks.revokeRoleLink.mockResolvedValue({ granted: false });
    await expect(
      setPersonRoleAction(
        form({ user_id: USER_ID, role_id: ROLE_ID, intent: "revoke" })
      )
    ).rejects.toThrow(`NEXT_REDIRECT /people/${USER_ID}?notice=role-revoked`);
    expect(mocks.revokeRoleLink).toHaveBeenCalledWith(
      "staff-token",
      USER_ID,
      ROLE_ID
    );
    expect(mocks.grantRoleLink).not.toHaveBeenCalled();
  });

  it("does not claim a revoke when the role is still held through an organisation", async () => {
    mocks.revokeRoleLink.mockResolvedValue({ granted: false });
    readBack({
      assignments: [{ is_effective: true, role_id: ROLE_ID }],
      roleNames: ["console-staff"],
    });
    await expect(
      setPersonRoleAction(
        form({ user_id: USER_ID, role_id: ROLE_ID, intent: "revoke" })
      )
    ).rejects.toThrow(
      `NEXT_REDIRECT /people/${USER_ID}?notice=role-still-held`
    );
  });

  it("says the revoke is unverified when the person cannot be read back", async () => {
    mocks.revokeRoleLink.mockResolvedValue({ granted: false });
    readBack({ found: false });
    await expect(
      setPersonRoleAction(
        form({ user_id: USER_ID, role_id: ROLE_ID, intent: "revoke" })
      )
    ).rejects.toThrow(
      `NEXT_REDIRECT /people/${USER_ID}?notice=role-unverified`
    );
  });

  it("sends a 403 step_up_required back as the step-up notice", async () => {
    mocks.grantRoleLink.mockRejectedValue(
      apiError(403, "Needs a fresh code", "step_up_required")
    );
    await expect(
      setPersonRoleAction(
        form({ user_id: USER_ID, role_id: ROLE_ID, intent: "grant" })
      )
    ).rejects.toThrow(
      `NEXT_REDIRECT /people/${USER_ID}?notice=step-up-required`
    );
  });

  it("refuses an unknown intent without calling the API", async () => {
    await expect(
      setPersonRoleAction(
        form({ user_id: USER_ID, role_id: ROLE_ID, intent: "delete" })
      )
    ).rejects.toThrow("notice=failed");
    expect(mocks.grantRoleLink).not.toHaveBeenCalled();
    expect(mocks.revokeRoleLink).not.toHaveBeenCalled();
  });

  it("revokes an organisation assignment, then reports clear when nothing else holds the role", async () => {
    mocks.revokeRoleAssignment.mockResolvedValue(undefined);
    await expect(
      revokeAssignmentAction(
        form({
          user_id: USER_ID,
          assignment_id: ASSIGNMENT_ID,
          role_id: ROLE_ID,
        })
      )
    ).rejects.toThrow(`NEXT_REDIRECT /people/${USER_ID}?notice=role-revoked`);
    expect(mocks.revokeRoleAssignment).toHaveBeenCalledWith(
      "staff-token",
      ASSIGNMENT_ID
    );
  });

  it("reports still held when a plain link keeps the role after an assignment revoke", async () => {
    mocks.revokeRoleAssignment.mockResolvedValue(undefined);
    readBack({ roleNames: ["console-staff"] });
    await expect(
      revokeAssignmentAction(
        form({
          user_id: USER_ID,
          assignment_id: ASSIGNMENT_ID,
          role_id: ROLE_ID,
        })
      )
    ).rejects.toThrow(
      `NEXT_REDIRECT /people/${USER_ID}?notice=role-still-held`
    );
  });
});

describe("restoreAccountAction", () => {
  const RESTORED = `NEXT_REDIRECT /people/${USER_ID}?notice=account-restored`;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.restoreClosedAccount.mockResolvedValue({});
    mocks.sectionGate.mockResolvedValue({
      accessToken: "staff-token",
      status: "staff",
    });
  });

  it("keeps the address and the authenticator unless asked", async () => {
    await expect(
      restoreAccountAction(
        EMPTY_RESTORE,
        form({ email: " ", closure_id: CLOSURE_ID, user_id: USER_ID })
      )
    ).rejects.toThrow(RESTORED);
    expect(mocks.restoreClosedAccount).toHaveBeenCalledExactlyOnceWith(
      "staff-token",
      USER_ID,
      { restore_closure_id: CLOSURE_ID }
    );
  });

  it("sends a new address and the removal that was ticked", async () => {
    await expect(
      restoreAccountAction(
        EMPTY_RESTORE,
        form({
          email: "ada.new@example.org",
          remove_authenticator: "yes",
          closure_id: CLOSURE_ID,
          user_id: USER_ID,
        })
      )
    ).rejects.toThrow(RESTORED);
    expect(mocks.restoreClosedAccount).toHaveBeenCalledWith(
      "staff-token",
      USER_ID,
      {
        email: "ada.new@example.org",
        remove_authenticator: true,
        restore_closure_id: CLOSURE_ID,
      }
    );
  });

  it("sends nothing for a wrong address and keeps what was typed", async () => {
    const state = await restoreAccountAction(
      EMPTY_RESTORE,
      form({
        email: "ada",
        remove_authenticator: "yes",
        closure_id: CLOSURE_ID,
        user_id: USER_ID,
      })
    );
    expect(mocks.restoreClosedAccount).not.toHaveBeenCalled();
    expect(state.message).toContain("not an email address");
    expect(state.values).toEqual({ email: "ada", removeAuthenticator: true });
  });

  it("asks for the code and keeps the fields on a step-up refusal", async () => {
    mocks.restoreClosedAccount.mockRejectedValue(
      apiError(403, "Step-up required", "step_up_required")
    );
    const state = await restoreAccountAction(
      EMPTY_RESTORE,
      form({
        email: "ada.new@example.org",
        closure_id: CLOSURE_ID,
        user_id: USER_ID,
      })
    );
    expect(state.stepUp).toBe(true);
    // The passkey does not count here, so it is not named.
    expect(state.message).toContain("a code from your authenticator");
    expect(state.message).not.toContain("passkey");
    expect(state.values.email).toBe("ada.new@example.org");
  });

  it("does not ask to sign in again when the person is not a superuser", async () => {
    mocks.restoreClosedAccount.mockRejectedValue(apiError(403, "No"));
    const state = await restoreAccountAction(
      EMPTY_RESTORE,
      form({ closure_id: CLOSURE_ID, user_id: USER_ID })
    );
    expect(state.stepUp).toBe(false);
    expect(state.message).toContain("Only a superuser");
  });

  it("says what a conflict can mean", async () => {
    mocks.restoreClosedAccount.mockRejectedValue(apiError(409, "taken"));
    const state = await restoreAccountAction(
      EMPTY_RESTORE,
      form({ closure_id: CLOSURE_ID, user_id: USER_ID })
    );
    expect(state.stepUp).toBe(false);
    expect(state.message).toContain("Nothing was changed");
  });

  it("keeps what was typed when the administrator's own sign-in has ended", async () => {
    const typed = () =>
      form({
        closure_id: CLOSURE_ID,
        email: "ada.new@example.org",
        user_id: USER_ID,
      });
    mocks.sectionGate.mockResolvedValueOnce({ status: "signed-out" });
    const before = await restoreAccountAction(EMPTY_RESTORE, typed());
    expect(mocks.restoreClosedAccount).not.toHaveBeenCalled();
    mocks.restoreClosedAccount.mockRejectedValue(apiError(401, "expired"));
    const during = await restoreAccountAction(EMPTY_RESTORE, typed());
    for (const state of [before, during]) {
      expect(state.message).toContain("your own sign-in has ended");
      expect(state.values.email).toBe("ada.new@example.org");
    }
  });
});
