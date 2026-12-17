import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadUnionCoverage } from "@/lib/hr-setup-union-coverage";
import SetupUnionCoveragePage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-setup-union-coverage", () => ({
  loadUnionCoverage: vi.fn(),
}));
vi.mock("./actions", () => ({ saveCoverageAction: vi.fn() }));

const NO_STAFF = /No staff are recorded/u;
const ADMINS_ONLY = /set up by HR administrators/u;
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const PROFILE = {
  user_id: "22222222-2222-4222-8222-222222222222",
  full_name: "Ada Example",
  employee_number: "E1",
  union_covered: true,
  worker_type: null,
  effective_worker_type: "SHIFT",
} as never;

function props(orgSlug: string, departmentId = "dep-1") {
  return { params: Promise.resolve({ orgSlug, departmentId }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations)
    .mockReset()
    .mockResolvedValue({ ok: true, organisations: [GAA] });
  vi.mocked(loadSetupDepartments)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      departments: [{ id: "dep-1", name: "Fire" }] as never,
    });
  vi.mocked(loadUnionCoverage)
    .mockReset()
    .mockResolvedValue({ ok: true, profiles: [PROFILE] });
});

describe("union coverage page", () => {
  it("shows a form per person with a labelled save button", async () => {
    render(await SetupUnionCoveragePage(props("gaa")));
    expect(screen.getByText("Ada Example", { exact: false })).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "Covered by the union agreement" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Save union coverage for Ada Example",
      })
    ).toBeTruthy();
  });

  it("shows an alert, never an empty list, when the read fails", async () => {
    vi.mocked(loadUnionCoverage).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await SetupUnionCoveragePage(props("gaa")));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText(NO_STAFF)).toBeNull();
  });

  it("shows no names when the API refuses the caller", async () => {
    vi.mocked(loadUnionCoverage).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupUnionCoveragePage(props("gaa")));
    expect(screen.queryByText("Ada Example", { exact: false })).toBeNull();
    expect(screen.getByText(ADMINS_ONLY)).toBeTruthy();
  });

  it("reads no profiles for a foreign slug", async () => {
    render(await SetupUnionCoveragePage(props("other")));
    expect(loadUnionCoverage).not.toHaveBeenCalled();
  });

  it("reads no profiles for a department of another organisation", async () => {
    render(await SetupUnionCoveragePage(props("gaa", "dep-foreign")));
    expect(loadUnionCoverage).not.toHaveBeenCalled();
    expect(
      screen.getByText("This department is not in this organisation.")
    ).toBeTruthy();
  });
});
