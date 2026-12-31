import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  jobRolesOffered,
  loadJobImport,
  loadJobRoles,
} from "@/lib/hr-job-roles";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import JobPage from "./[gradeId]/page";
import JobRolesPage from "./page";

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
vi.mock("@/lib/hr-job-roles", () => ({
  jobRolesOffered: vi.fn(),
  loadJobImport: vi.fn(),
  loadJobRoles: vi.fn(),
}));
vi.mock("./actions", () => ({
  importJobsAction: vi.fn(),
  saveJobRolesAction: vi.fn(),
  startJobRolesAction: vi.fn(),
}));

const GAA = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const ADMINS = /for Barrels administrators/u;
const COMPLETE = /has all the jobs of the structure of 1 May 2026/u;
const COMPARE = /could not be compared/u;
const LOAD = /could not load the job roles/u;
const MISSING = /not in this organisation/u;
const STARTER = "Use the ready-made list for Met Office";
const params = Promise.resolve({ orgSlug: "gaa" });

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
  vi.mocked(loadJobImport).mockResolvedValue({
    ok: true,
    value: {
      departments: [],
      missing_departments: [],
      source_date: "2026-05-01",
    },
  });
  vi.mocked(loadJobRoles).mockResolvedValue({
    ok: true,
    value: {
      choices: [],
      jobs: [
        {
          department_id: "gms",
          grade_id: "GMS SENIOR",
          grade_label: "Senior",
          includes_grade_ids: [],
          membership_roles: [],
          roles: [],
        },
      ],
      membership_choices: [],
      starter_department_ids: ["gms"],
    },
  });
});

it("lists each department's jobs by name, with the ready-made list", async () => {
  render(await JobRolesPage({ params }));
  expect(screen.getByRole("heading", { name: "Met Office" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Senior" })).toHaveAttribute(
    "href",
    "/gaa/setup/job-roles/GMS%20SENIOR"
  );
  expect(screen.getByRole("button", { name: STARTER })).toBeVisible();
  expect(screen.getByText(COMPLETE)).toBeVisible();
});

it("still works when only the structure cannot be read", async () => {
  vi.mocked(loadJobImport).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  render(await JobRolesPage({ params }));
  expect(screen.getByRole("alert")).toHaveTextContent(COMPARE);
  expect(screen.getByRole("link", { name: "Senior" })).toBeVisible();
});

it("reads nothing for somebody it is not offered to", async () => {
  vi.mocked(jobRolesOffered).mockResolvedValue(false);
  render(await JobRolesPage({ params }));
  expect(screen.getByText(ADMINS)).toBeVisible();
  expect(loadJobRoles).not.toHaveBeenCalled();
});

it("says that it could not load, never an empty list", async () => {
  vi.mocked(loadJobRoles).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  render(await JobRolesPage({ params }));
  expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
});

it("opens one job, and none of another organisation", async () => {
  const job = (gradeId: string) =>
    JobPage({ params: Promise.resolve({ gradeId, orgSlug: "gaa" }) });
  render(await job("GMS%20SENIOR")).unmount();
  render(await job("GMS%20SENIOR"));
  expect(screen.getByRole("button", { name: "Save list" })).toBeVisible();
  render(await job("FOREIGN"));
  expect(screen.getByText(MISSING)).toBeVisible();
});
