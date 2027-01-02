import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getUser: vi.fn(),
  listHrEmployers: vi.fn(),
  readAdminPerson: vi.fn(),
  listPeople: vi.fn(),
  listRoleAssignments: vi.fn(),
  listRoles: vi.fn(),
}));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));

vi.mock("@/lib/roles-api", () => api);
vi.mock("@/lib/staff-gate", () => gate);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/app/(console)/step-up-actions", () => ({
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));

const { default: PersonPage } = await import("./page");

const PATTERN_GRANT_REVOKE = /Grant|Revoke/u;
const PATTERN_CLOSED_UNTIL = /29 January 2027/u;
const PATTERN_SUPERUSER_CAN = /A superuser can restore it/u;
const PATTERN_NOT_IN_ROLE = /Your role does not show/u;
const PATTERN_ROLES = /roles/u;
const PATTERN_CONSOLE_STAFF = /console-staff/u;

const ROW_PATTERN_0 = PATTERN_CONSOLE_STAFF;
const ROW_PATTERN_1 = PATTERN_GRANT_REVOKE;

const ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ROLE_ID = "3f2b8c1e-9a4d-4e7f-8b2a-1c2d3e4f5a6b";
const USER = {
  id: ID,
  email: "ada@example.org",
  full_name: "Ada Lovelace",
  is_active: true,
  is_superuser: false,
  registration_pending: false,
};

const STAFF = {
  status: "staff",
  accessToken: "tok",
  email: "me@barrels.gd",
  isSuperuser: true,
  name: "Me",
};

function params(id: string) {
  return { params: Promise.resolve({ id }), searchParams: Promise.resolve({}) };
}

describe("person page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.requireGate.mockResolvedValue(STAFF);
    api.getUser.mockResolvedValue(USER);
    api.listRoles.mockResolvedValue({
      count: 1,
      page: 1,
      size: 100,
      data: [
        {
          id: ROLE_ID,
          name: "console-staff",
          description: "",
          permission_keys: [],
          holder_count: 1,
        },
      ],
    });
    api.listRoleAssignments.mockResolvedValue({ count: 0, data: [] });
    api.listPeople.mockResolvedValue({
      count: 1,
      page: 1,
      size: 50,
      data: [
        {
          id: ID,
          full_name: "Ada Lovelace",
          email: "ada@example.org",
          status: "active",
          is_superuser: false,
          organisations: [],
          role_names: ["console-staff"],
          created_at: "2026-11-01T00:00:00Z",
          last_login_at: null,
        },
      ],
    });
  });

  it("offers to restore an account that its owner deleted", async () => {
    api.getUser.mockResolvedValue({
      ...USER,
      closed_until: "2027-01-30T01:00:00Z",
      closure_id: "5b0c4f0a-3a55-4a0e-9a53-5b8d1f0e7c21",
      is_active: false,
    });
    render(await PersonPage(params(ID)));
    expect(
      screen.getByRole("heading", { name: "Deleted by its owner" })
    ).toBeTruthy();
    // Grenada's date, not UTC's.
    expect(screen.getByText(PATTERN_CLOSED_UNTIL)).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Also remove the authenticator",
      }).checked
    ).toBe(false);
    expect(
      screen.getByRole("button", { name: "Restore account" })
    ).toBeTruthy();
  });

  it("tells an administrator who may not restore who can", async () => {
    gate.requireGate.mockResolvedValueOnce({
      ...STAFF,
      isSuperuser: false,
    });
    api.getUser.mockResolvedValue({
      ...USER,
      closed_until: "2027-01-30T01:00:00Z",
      closure_id: "5b0c4f0a-3a55-4a0e-9a53-5b8d1f0e7c21",
      is_active: false,
    });
    render(await PersonPage(params(ID)));
    expect(
      screen.queryByRole("button", { name: "Restore account" })
    ).toBeNull();
    expect(screen.getByText(PATTERN_SUPERUSER_CAN)).toBeTruthy();
  });

  it.each([
    [false, 0, 1],
    [true, 2, 0],
  ])(
    "asks only a superuser (%s) to sign in again when the role lists are refused",
    async (isSuperuser, alerts, quiet) => {
      gate.requireGate.mockResolvedValueOnce({ ...STAFF, isSuperuser });
      const refused = Object.assign(new Error("api"), {
        detail: "Not enough permissions",
        status: 403,
      });
      api.listRoles.mockRejectedValueOnce(refused);
      api.listRoleAssignments.mockRejectedValueOnce(refused);
      render(await PersonPage(params(ID)));
      expect(screen.queryAllByRole("alert")).toHaveLength(alerts);
      expect(screen.queryAllByText(PATTERN_NOT_IN_ROLE)).toHaveLength(quiet);
      expect(
        screen.queryAllByRole("heading", { name: PATTERN_ROLES })
      ).toHaveLength(alerts);
    }
  );

  it.each([
    [false, 0, 1],
    [true, 1, 0],
  ])(
    "asks only a superuser (%s) to sign in again when the person is refused",
    async (isSuperuser, alerts, quiet) => {
      gate.requireGate.mockResolvedValueOnce({ ...STAFF, isSuperuser });
      api.getUser.mockRejectedValueOnce(
        Object.assign(new Error("api"), { detail: "x", status: 403 })
      );
      render(await PersonPage(params(ID)));
      expect(screen.queryAllByRole("alert")).toHaveLength(alerts);
      expect(screen.queryAllByText(PATTERN_NOT_IN_ROLE)).toHaveLength(quiet);
    }
  );

  it("offers no restore for an account that was switched off", async () => {
    api.getUser.mockResolvedValue({
      ...USER,
      closed_until: null,
      is_active: false,
    });
    render(await PersonPage(params(ID)));
    expect(
      screen.queryByRole("button", { name: "Restore account" })
    ).toBeNull();
  });

  it("shows the held role with a revoke control", async () => {
    render(await PersonPage(params(ID)));
    expect(screen.getByRole("heading", { name: "Ada Lovelace" })).toBeTruthy();
    const row = screen.getByRole("row", { name: ROW_PATTERN_0 });
    expect(row.textContent).toContain("Held");
    expect(
      screen.getByRole("button", { name: "Revoke plain link to console-staff" })
    ).toBeTruthy();
    expect(screen.getByText("Not a member of any organisation.")).toBeTruthy();
  });

  it("shows an organisation-held role without a plain-link revoke, and revokes it from its assignment", async () => {
    api.listRoleAssignments.mockResolvedValue({
      count: 1,
      data: [
        {
          id: "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8",
          role_id: ROLE_ID,
          organisation_id: "org-1",
          user_id: ID,
          is_effective: true,
        },
      ],
    });
    api.listPeople.mockResolvedValue({
      count: 1,
      page: 1,
      size: 50,
      data: [
        {
          id: ID,
          full_name: "Ada Lovelace",
          email: "ada@example.org",
          status: "active",
          is_superuser: false,
          organisations: [
            {
              organisation_id: "org-1",
              name: "Grenada Airports Authority",
              membership_role: "member",
              membership_status: "active",
            },
          ],
          role_names: ["console-staff"],
          created_at: "2026-11-01T00:00:00Z",
          last_login_at: null,
        },
      ],
    });
    render(await PersonPage(params(ID)));
    expect(
      screen.queryByRole("button", {
        name: "Revoke plain link to console-staff",
      })
    ).toBeNull();
    expect(screen.getByText("Through an organisation")).toBeTruthy();
    const assignmentRow = screen
      .getAllByRole("row")
      .find((row) => row.textContent?.includes("Grenada Airports Authority"));
    expect(assignmentRow?.textContent).toContain("console-staff");
    expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
  });

  it("says the roles are unknown when the person cannot be matched in the list", async () => {
    api.listPeople.mockResolvedValue({ count: 0, page: 1, size: 50, data: [] });
    render(await PersonPage(params(ID)));
    expect(screen.getByText("Unknown")).toBeTruthy();
    expect(screen.queryByRole("button", { name: ROW_PATTERN_1 })).toBeNull();
  });

  it("shows a fixed message for a section that fails, and keeps the rest", async () => {
    api.listRoleAssignments.mockRejectedValue(
      Object.assign(new Error("api"), { status: 500, detail: "down" })
    );
    render(await PersonPage(params(ID)));
    expect(screen.getByRole("alert").textContent).toBe(
      "This could not be loaded. Reload the page to try again."
    );
    expect(screen.getByRole("row", { name: ROW_PATTERN_0 })).toBeTruthy();
  });

  it("shows the authenticator code form after a role write needed a step-up", async () => {
    // setPersonRoleAction and revokeAssignmentAction redirect here with this notice.
    render(
      await PersonPage({
        params: Promise.resolve({ id: ID }),
        searchParams: Promise.resolve({ notice: "step-up-required" }),
      })
    );
    expect(
      screen.getByRole("heading", { name: "Confirm it's you" })
    ).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Authenticator code" })
    ).toBeTruthy();
  });

  it("shows no code form without the step-up notice", async () => {
    render(await PersonPage(params(ID)));
    expect(
      screen.queryByRole("textbox", { name: "Authenticator code" })
    ).toBeNull();
  });

  it("is not found for an id that is not a UUID, without calling the API", async () => {
    await expect(PersonPage(params("not-a-uuid"))).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
    expect(api.getUser).not.toHaveBeenCalled();
  });
});

describe("first HR administrator", () => {
  beforeEach(() => {
    gate.requireGate.mockResolvedValue({ ...STAFF, userId: ROLE_ID });
    api.readAdminPerson.mockResolvedValue({ ...USER, status: "active" });
    api.listHrEmployers.mockResolvedValue([
      { id: "one", name: "Example", has_hr_admin: false },
    ]);
  });
  async function show(notice = "", org = "one") {
    const { default: Page } = await import("./first-hr-admin/page");
    render(
      await Page({
        ...params(ID),
        searchParams: Promise.resolve({ notice, org }),
      })
    );
  }
  it("links from the person", async () => {
    api.listRoles.mockResolvedValue({
      data: [{ id: ROLE_ID, name: "hr-admin" }],
    });
    api.listRoleAssignments.mockResolvedValue({ data: [] });
    api.listPeople.mockResolvedValue({
      data: [{ ...USER, organisations: [], role_names: [] }],
    });
    render(await PersonPage(params(ID)));
    expect(screen.getByText("First HR administrator")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Choose an organisation" })
    ).toHaveAttribute("href", `/people/${ID}/first-hr-admin`);
    expect(screen.queryByText("Grant hr-admin")).toBeNull();
  });
  it("asks for a code for the chosen organisation", async () => {
    await show();
    expect(screen.getByLabelText("Authenticator code")).toBeRequired();
    expect(
      screen.getByRole("button", { name: "Confirm appointment" })
    ).toBeVisible();
  });
  it("refuses self", async () => {
    gate.requireGate.mockResolvedValue({ ...STAFF, userId: ID });
    await show();
    expect(screen.getByText("You cannot appoint yourself.")).toBeVisible();
  });
  it("refuses closed accounts", async () => {
    api.readAdminPerson.mockResolvedValue({ ...USER, status: "inactive" });
    await show();
    expect(
      screen.getByText("This account is closed or inactive.")
    ).toBeVisible();
  });
  it("handles an empty list", async () => {
    api.listHrEmployers.mockResolvedValue([]);
    await show();
    expect(screen.getByText("No active organisations have HR.")).toBeVisible();
  });
  it("disables occupied organisations", async () => {
    api.listHrEmployers.mockResolvedValue([
      { id: "one", name: "Example", has_hr_admin: true },
    ]);
    await show();
    expect(screen.getByRole("radio")).toBeDisabled();
    expect(screen.getByRole("link", { name: "Barrels HR" })).toBeVisible();
  });
  it.each([
    ["verify", "This person needs to verify their email first."],
    ["code", "Enter a fresh authenticator code and confirm again."],
    [
      "taken",
      "This organisation already has an HR administrator. Give roles in Barrels HR.",
    ],
  ])("shows %s", async (notice, message) => {
    await show(notice);
    expect(screen.getByText(message)).toBeVisible();
  });
  it("does not confirm an appointment from the address alone", async () => {
    await show("appointed");
    expect(screen.getByRole("alert")).toHaveTextContent("We could not confirm");
  });
  it("confirms the person and organisation", async () => {
    api.readAdminPerson.mockResolvedValue({
      ...USER,
      status: "active",
      assignments: [
        {
          role_name: "hr-admin",
          organisation_id: "one",
          organisation_name: "Example",
        },
      ],
    });
    await show("appointed");
    expect(
      screen.getByText("Ada Lovelace is now HR administrator of Example.")
    ).toBeVisible();
  });
});
