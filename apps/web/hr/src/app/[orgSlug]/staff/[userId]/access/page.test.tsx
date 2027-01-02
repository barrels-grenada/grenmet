import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { jobRolesOffered } from "@/lib/hr-job-roles";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadStaffRecord } from "@/lib/hr-staff";
import { loadRolesOfPerson } from "@/lib/hr-staff-access";
import { loadGrantsOfPerson, managesTeam } from "@/lib/hr-staff-grants";
import AccessPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "admin@example.com",
    name: null,
    userId: "me",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({ loadStaffRecord: vi.fn() }));
vi.mock("@/lib/hr-job-roles", () => ({ jobRolesOffered: vi.fn() }));
vi.mock("@/lib/hr-staff-access", () => ({ loadRolesOfPerson: vi.fn() }));
vi.mock("@/lib/hr-staff-grants", () => ({
  loadGrantsOfPerson: vi.fn(),
  managesTeam: vi.fn(),
}));
vi.mock("./actions", () => ({ changeAccessAction: vi.fn() }));

const GAA = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const ONLY = /Only a Barrels administrator/u;
const NOT_MEMBER = /not in the organisation's team/u;
const OWN = /your own account/u;
const NEEDS = /Needs a department/u;
const NOTHING = "Choose Give or Take away above.";

const open = async () =>
  render(
    await AccessPage({
      params: Promise.resolve({ orgSlug: "gaa", userId: "ada" }),
    })
  );

const record = (values: Record<string, unknown>) =>
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: {
      email_verified: true,
      name: "Ada",
      user_id: "ada",
      ...values,
    } as never,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(jobRolesOffered).mockResolvedValue(false);
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    ok: true,
    superuser: true,
  } as never);
  vi.mocked(loadSetupDepartments).mockResolvedValue({
    departments: [],
    ok: true,
  });
  record({});
  vi.mocked(managesTeam).mockResolvedValue(false);
  vi.mocked(loadGrantsOfPerson).mockResolvedValue({
    ok: false,
    reason: "not-granted",
  });
  vi.mocked(loadRolesOfPerson).mockResolvedValue({
    ok: true,
    value: {
      assignments: [
        {
          id: "a-1",
          organisation_id: "org-1",
          role_id: "r-rec",
          scope: "ALL",
        },
      ] as never,
      roles: [
        { id: "r-rec", name: "hr-recorder" },
        { id: "r-lead", name: "gms-lead" },
        { id: "r-man", name: "department-manager" },
      ] as never,
    },
  });
});

it("reads nobody's record for somebody who is not a superuser", async () => {
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    ok: true,
    superuser: false,
  } as never);
  await open();
  expect(screen.getByText(ONLY)).toBeVisible();
  expect(loadStaffRecord).not.toHaveBeenCalled();
});

it("offers nothing on your own account", async () => {
  record({ user_id: "me" });
  await open();
  expect(screen.getByText(OWN)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("names each ticked change at the foot and clears it on Cancel", async () => {
  await open();
  expect(screen.getByText(NOTHING)).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: "Give GMS lead" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Take away HR recorder" })
  );
  expect(
    screen.getByText("Take away HR recorder, Give GMS lead")
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByText(NOTHING)).toBeVisible();
});

it("offers no department role to a person without a department", async () => {
  await open();
  expect(screen.getByText(NEEDS)).toBeVisible();
  expect(
    screen.queryByRole("checkbox", { name: "Give Department manager" })
  ).toBeNull();
});

it("shows an owner the organisation roles and none of the others", async () => {
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    ok: true,
    superuser: false,
  } as never);
  vi.mocked(managesTeam).mockResolvedValue(true);
  vi.mocked(loadGrantsOfPerson).mockResolvedValue({
    ok: true,
    value: {
      member: true,
      membershipId: "m-1",
      bundles: [
        {
          description: "Read units and leases",
          grantable: true,
          label: "Tenancies viewer",
          product: "tenancies",
          role_key: "tenancies-viewer",
        },
      ] as never,
      grants: [],
    },
  });
  await open();
  expect(
    screen.getByRole("checkbox", { name: "Give Tenancies viewer" })
  ).toBeVisible();
  expect(screen.getByRole("heading", { name: "Tenants" })).toBeVisible();
  expect(loadRolesOfPerson).not.toHaveBeenCalled();
});

it("says why there are no organisation roles for somebody outside the team", async () => {
  vi.mocked(loadGrantsOfPerson).mockResolvedValue({
    ok: true,
    value: { member: false },
  });
  await open();
  expect(screen.getByText(NOT_MEMBER)).toBeVisible();
});
