import type { JobRolesPlan } from "@barrelsgd/api-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { jobRolesOffered, loadJobRolesPlan } from "@/lib/hr-job-roles";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import { confirmJobRolesAction } from "./actions";
import PersonRolesPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "me",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadStaffRecord: vi.fn(),
}));
vi.mock("@/lib/hr-job-roles", () => ({
  jobRolesOffered: vi.fn(),
  loadJobRolesPlan: vi.fn(),
}));
vi.mock("./actions", () => ({ confirmJobRolesAction: vi.fn() }));

const GAA = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const PLAN: JobRolesPlan = {
  add: [
    {
      ask_first: false,
      high_risk: false,
      name: "Observer",
      reach: "department",
      role_id: "role-1",
    },
  ],
  configured: true,
  department_id: "gms",
  grade_id: "JUNIOR",
  grade_label: "Junior",
  revision: "r1",
};
const ADMINS = /for Barrels administrators/u;
const UNCONFIRMED = /has not confirmed their email address/u;
const PREVIEW = /This is a preview/u;
const SWITCHED_OFF = /Their job, JUNIOR, is switched off/u;
const CHANGED = "Not saved: their job changed.";
const CONFIRM = /Confirm the ticked roles/u;
const OWN = /your own account/u;
const NOT_STAFF = /not on the staff/u;

const open = (grade?: string) =>
  PersonRolesPage({
    params: Promise.resolve({ orgSlug: "gaa", userId: "ada" }),
    searchParams: Promise.resolve({ grade }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(jobRolesOffered).mockResolvedValue(true);
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadSetupDepartments).mockResolvedValue({
    departments: [{ id: "gms", name: "Met Office" }] as never,
    ok: true,
  });
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    grades: ["JUNIOR", "SENIOR"].map((id) => ({
      department_id: "gms",
      id,
      is_active: true,
      label: id,
    })) as never,
    ok: true,
  });
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: {
      email_verified: true,
      grade_id: "JUNIOR",
      name: "Ada",
      user_id: "ada",
    } as never,
  });
  vi.mocked(loadJobRolesPlan).mockResolvedValue({ ok: true, value: PLAN });
});

it("offers the roles of the job that the person has", async () => {
  render(await open());
  expect(loadJobRolesPlan).toHaveBeenCalledWith("tok-1", "JUNIOR", "ada");
  expect(screen.getByRole("checkbox", { name: "Observer" })).toBeChecked();
});

it("says at once that an unconfirmed address allows only ordinary access", async () => {
  render(await open()).unmount();
  expect(screen.queryByText(UNCONFIRMED)).toBeNull();
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: {
      email_verified: false,
      grade_id: "JUNIOR",
      name: "Ada",
      user_id: "ada",
    } as never,
  });
  render(await open());
  expect(screen.getByText(UNCONFIRMED)).toBeVisible();
});

it("only previews another job, and looks up none of another organisation", async () => {
  render(await open("SENIOR")).unmount();
  expect(loadJobRolesPlan).toHaveBeenLastCalledWith("tok-1", "SENIOR", "ada");
  render(await open("SENIOR"));
  expect(screen.getByText(PREVIEW)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  await open("FOREIGN");
  expect(loadJobRolesPlan).toHaveBeenLastCalledWith("tok-1", "JUNIOR", "ada");
});

it("says that the person's job is switched off and still offers the others", async () => {
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    grades: ["JUNIOR", "SENIOR"].map((id) => ({
      department_id: "gms",
      id,
      is_active: id !== "JUNIOR",
      label: id,
    })) as never,
    ok: true,
  });
  render(await open()).unmount();
  expect(loadJobRolesPlan).not.toHaveBeenCalled();
  const page = render(await open());
  expect(screen.getByText(SWITCHED_OFF)).toBeVisible();
  expect(screen.queryByText(ADMINS)).toBeNull();
  expect(
    screen.getAllByRole("option").map((option) => option.textContent)
  ).toEqual(["Choose a job", "Met Office: SENIOR"]);
  page.unmount();
  render(await open("SENIOR"));
  expect(loadJobRolesPlan).toHaveBeenCalledWith("tok-1", "SENIOR", "ada");
  expect(screen.getByText(PREVIEW)).toBeVisible();
});

it("keeps the form and its message when the person's job changed meanwhile", async () => {
  vi.mocked(confirmJobRolesAction).mockResolvedValue({
    message: CHANGED,
    status: "error",
  } as never);
  const page = render(await open());
  fireEvent.click(screen.getByRole("button", { name: CONFIRM }));
  expect(await screen.findByText(CHANGED)).toBeVisible();
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: {
      email_verified: true,
      grade_id: "SENIOR",
      name: "Ada",
      user_id: "ada",
    } as never,
  });
  vi.mocked(loadJobRolesPlan).mockResolvedValue({
    ok: true,
    value: { ...PLAN, grade_id: "SENIOR", revision: "r2" },
  });
  page.rerender(await open());
  expect(screen.getByText(CHANGED)).toBeVisible();
});

it("reads nothing for somebody it is not offered to", async () => {
  vi.mocked(jobRolesOffered).mockResolvedValue(false);
  render(await open());
  expect(screen.getByText(ADMINS)).toBeVisible();
  expect(loadStaffRecord).not.toHaveBeenCalled();
});

it("says so for an own account and for a person of another organisation", async () => {
  vi.mocked(loadJobRolesPlan).mockResolvedValue({
    ok: true,
    value: { ...PLAN, blocked: "own_access" },
  });
  render(await open());
  expect(screen.getByText(OWN)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: false,
    reason: "not-found",
  });
  render(await open());
  expect(screen.getByText(NOT_STAFF)).toBeVisible();
});
