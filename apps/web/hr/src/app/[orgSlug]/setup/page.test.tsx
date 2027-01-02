import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades, loadOrganisationStaff } from "@/lib/hr-staff";
import SetupPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-job-roles", () => ({
  jobRolesOffered: vi.fn(async () => false),
}));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadOrganisationStaff: vi.fn(),
}));

const STAFF_PORTAL = /staff portal/u;
const ADMINS_ONLY = /HR setup is for HR administrators/u;
const DEPARTMENT_COUNT = /department$/u;

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadSetupDepartments).mockReset();
  vi.mocked(loadOrganisationGrades).mockReset();
  vi.mocked(loadOrganisationStaff).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("HR setup (/<orgSlug>/setup)", () => {
  it("lists the jobs in order with what is already set up", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: true,
      departments: [
        { id: "ops", organisation_id: GAA.id, code: "ops", name: "Operations" },
      ],
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: true,
      grades: [],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [],
    });
    render(await SetupPage(params("gaa")));

    expect(
      screen.getByRole("heading", { level: 1, name: "HR setup" })
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    ).toEqual(["1. Structure", "2. People", "3. Calendar and rules"]);
    expect(loadSetupDepartments).toHaveBeenCalledWith("tok-1", GAA.id);
    const ids = screen
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-labelledby"));
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(document.getElementById(id ?? "")).not.toBeEmptyDOMElement();
    }
    expect(screen.getByText("1 department")).toBeInTheDocument();
    expect(screen.getByText("0 active grades")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Departments" })).toHaveAttribute(
      "href",
      "/gaa/setup/departments"
    );
    expect(screen.getByRole("link", { name: "Staff" })).toHaveAttribute(
      "href",
      "/gaa/staff"
    );
  });

  it("links all ten sections inside this app and none to the portal", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: true,
      departments: [],
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: true,
      grades: [],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [],
    });
    render(await SetupPage(params("gaa")));

    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    for (const path of [
      "departments",
      "grades",
      "baseline",
      "balance-import",
      "shifts",
      "holidays",
      "roster-rules",
      "notifications",
      "policies",
    ]) {
      expect(hrefs).toContain(`/gaa/setup/${path}`);
    }
    expect(hrefs).toContain("/gaa/staff");
    expect(hrefs.filter((href) => href?.startsWith("http"))).toEqual([]);
    expect(screen.queryByText(STAFF_PORTAL)).not.toBeInTheDocument();
  });

  it("shows one plain sentence, and no setup, to someone who is not an HR administrator", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupPage(params("gaa")));

    expect(screen.getByText(ADMINS_ONLY)).toBeInTheDocument();
    expect(screen.queryByText("1. Structure")).not.toBeInTheDocument();
  });

  it("still lists the jobs, without counts, when a read fails", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await SetupPage(params("gaa")));

    expect(screen.getByText("1. Structure")).toBeInTheDocument();
    expect(screen.queryByText(DEPARTMENT_COUNT)).not.toBeInTheDocument();
  });

  it("shows the no-access page when the API says the organisation is not found", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    render(await SetupPage(params("gaa")));

    expect(screen.queryByText("1. Structure")).not.toBeInTheDocument();
    expect(screen.queryByText(ADMINS_ONLY)).not.toBeInTheDocument();
  });

  it("gives a foreign slug the same no-access page and reads nothing", async () => {
    render(await SetupPage(params("other")));

    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadSetupDepartments).not.toHaveBeenCalled();
  });
});
