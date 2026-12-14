import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import SetupDepartmentsPage from "./page";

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
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("./actions", () => ({ addDepartmentAction: vi.fn() }));

const NO_DEPARTMENTS = /No departments yet/u;
const ADMINS_ONLY = /set up by HR administrators/u;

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
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadSetupDepartments).mockReset();
});

describe("Departments setup (/<orgSlug>/setup/departments)", () => {
  it("lists departments and offers the one-field form", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: true,
      departments: [
        { id: "ops", organisation_id: GAA.id, code: "ops", name: "Operations" },
      ],
    });
    render(await SetupDepartmentsPage(params("gaa")));

    expect(screen.getByText("Operations")).toBeInTheDocument();
    expect(screen.getByLabelText("Department name")).toBeRequired();
    expect(
      screen.getByRole("button", { name: "Add department" })
    ).toBeInTheDocument();
  });

  it("says so when there are no departments yet", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: true,
      departments: [],
    });
    render(await SetupDepartmentsPage(params("gaa")));

    expect(screen.getByText(NO_DEPARTMENTS)).toBeInTheDocument();
  });

  it("never shows a failed read as an empty list, and hides the form", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await SetupDepartmentsPage(params("gaa")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the departments"
    );
    expect(screen.queryByText(NO_DEPARTMENTS)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Department name")).not.toBeInTheDocument();
  });

  it("tells a non-administrator it is for HR administrators", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupDepartmentsPage(params("gaa")));

    expect(screen.getByText(ADMINS_ONLY)).toBeInTheDocument();
    expect(screen.queryByLabelText("Department name")).not.toBeInTheDocument();
  });
});
