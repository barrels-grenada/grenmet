import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  loadOrganisationGrades,
  loadOrganisationStaff,
  loadStaffRecord,
} from "@/lib/hr-staff";
import OrganisationStaffPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadOrganisationStaff: vi.fn(),
  loadStaffRecord: vi.fn(),
}));
vi.mock("./actions", () => ({ addStaffAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "DEPARTMENT" as const,
};
const GMS = {
  id: "33333333-3333-4333-8333-333333333333",
  slug: "gms",
  name: "Grenada Meteorological Service",
  scope: "SELF" as const,
};
const ADA = {
  user_id: "44444444-4444-4444-8444-444444444444",
  email: "ada@example.com",
  name: "Ada Example",
  number: "S-001",
  department_id: "dep-1",
  grade_id: "grade-1",
  mailbox_ready: true,
  email_verified: true,
  employment_ready: true,
  status: "ready",
  account_active: true,
  registration_pending: false,
  employee_number: "E-100",
};
const PENDING = {
  user_id: "55555555-5555-4555-8555-555555555555",
  email: "ben@example.com",
  name: "Ben Example",
  number: "S-002",
  department_id: "dep-2",
  grade_id: "grade-2",
  mailbox_ready: false,
  email_verified: false,
  employment_ready: false,
  status: "draft",
  account_active: false,
  registration_pending: true,
};

const GRADE = {
  id: "grade-1",
  department_id: "dep-1",
  code: "OFFICER",
  label: "Officer",
  rank: 1,
  is_active: true,
};

const DEPARTMENTS = [
  { id: "dep-1", organisation_id: GAA.id, code: "MET", name: "Meteorology" },
  {
    id: "dep-2",
    organisation_id: GAA.id,
    code: "OPS",
    name: "Airport Operations",
  },
];

const ADA_LINK = /^Ada Example/u;
const BEN_LINK = /^Ben Example/u;
const ADMIN_ONLY_NOTICE = /The staff list is for HR administrators/u;

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadSetupDepartments).mockReset().mockResolvedValue({
    ok: true,
    departments: DEPARTMENTS,
  });
  vi.mocked(loadStaffRecord)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      record: {
        ...ADA,
        department_name: "Meteorology",
        grade_label: "Officer",
      },
    });
  vi.mocked(loadOrganisationStaff).mockReset();
  vi.mocked(loadOrganisationGrades).mockReset();
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    ok: true,
    grades: [GRADE],
  });
});

describe("organisation staff list (/<orgSlug>/staff)", () => {
  it("lists the staff of the organisation, read with its id from the person's own list", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA, GMS],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA, PENDING],
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(
      screen.getByRole("heading", { level: 1, name: "Staff" })
    ).toBeInTheDocument();
    expect(loadOrganisationStaff).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(screen.getByText("2 staff records")).toBeInTheDocument();

    const table = within(screen.getByRole("table", { name: "Staff" }));
    expect(
      table.getAllByRole("columnheader").map((cell) => cell.textContent)
    ).toEqual(["Name", "Department", "Grade", "Number", "Needs attention"]);
    const [, ada, ben] = table.getAllByRole("row");
    expect(ada).toHaveTextContent("Meteorology");
    expect(ada).toHaveTextContent("Officer");
    expect(ada).toHaveTextContent("E-100");
    expect(ada).not.toHaveTextContent("ada@example.com");
    expect(
      within(ada as HTMLElement).getByRole("link", { name: ADA_LINK })
    ).toHaveAttribute("href", `/gaa/staff/${ADA.user_id}`);
    expect(ben).toHaveTextContent("Staff access awaiting approval");
    expect(ben).not.toHaveTextContent("Email not confirmed");
    expect(ben).not.toHaveTextContent("Account disabled");
    expect(loadStaffRecord).toHaveBeenCalledWith("tok-1", GAA.id, ADA.user_id);
    expect(
      screen.getByRole("heading", { name: "Ada Example" })
    ).toBeInTheDocument();
  });

  it("opens the requested record only when the staff list contains that id", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA, PENDING],
    });
    await OrganisationStaffPage({
      ...params("gaa"),
      searchParams: Promise.resolve({ record: PENDING.user_id }),
    });
    await OrganisationStaffPage({
      ...params("gaa"),
      searchParams: Promise.resolve({ record: "unknown" }),
    });
    expect(loadStaffRecord).toHaveBeenNthCalledWith(
      1,
      "tok-1",
      GAA.id,
      PENDING.user_id
    );
    expect(loadStaffRecord).toHaveBeenNthCalledWith(
      2,
      "tok-1",
      GAA.id,
      ADA.user_id
    );
  });

  it("searches all identity fields and combines the filters with the attention count", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA, PENDING],
    });
    render(await OrganisationStaffPage(params("gaa")));
    const search = screen.getByRole("searchbox", {
      name: "Name, number or email",
    });
    const table = () => within(screen.getByRole("table", { name: "Staff" }));
    for (const query of [" aDA ", "-100", "S-001", "da@EXAMPLE"]) {
      fireEvent.change(search, { target: { value: query } });
      expect(table().getAllByRole("link")).toHaveLength(1);
      expect(table().getByRole("link", { name: ADA_LINK })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Needs attention 0" })
      ).toBeInTheDocument();
    }

    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Needs attention 1" }));
    expect(table().getAllByRole("link")).toHaveLength(1);
    expect(table().getByRole("link", { name: BEN_LINK })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Department" }), {
      target: { value: "dep-1" },
    });
    expect(
      screen.getByRole("button", { name: "Needs attention 0" })
    ).toBeInTheDocument();
    expect(screen.getByText("No staff found.")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Clear search and filters" })
    );
    expect(table().getAllByRole("link")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Everyone" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("shows a withdrawn credential, and someone whose employment is not active", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [
        { ...ADA, employment_ready: false, status: "inactive" },
        {
          ...ADA,
          employment_ready: false,
          employment_type: "FULL_TIME",
          start_date: "2019-03-04",
          status: "draft",
          user_id: PENDING.user_id,
        },
      ],
    });
    render(await OrganisationStaffPage(params("gaa")));
    const [, withdrawn] = screen.getAllByRole("row");
    expect(withdrawn).toHaveTextContent("Staff credential withdrawn");
    expect(withdrawn).not.toHaveTextContent("Staff access");
    expect(
      within(screen.getByRole("table", { name: "Staff" })).getAllByText(
        "Employment not active"
      ).length
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", { name: "Needs attention 0" })
    ).toBeInTheDocument();
  });

  it("says plainly when the organisation has no staff records yet", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({ ok: true, staff: [] });
    render(await OrganisationStaffPage(params("gaa")));

    expect(
      screen.getByText("No staff records for this organisation yet.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Staff" })
    ).not.toBeInTheDocument();
  });

  it("explains that the list is for HR administrators when the API refuses, without an alert", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(screen.getByText(ADMIN_ONLY_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Staff" })
    ).not.toBeInTheDocument();
  });

  it("says the staff list could not load when the read fails, and never shows an empty list", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the staff list just now"
    );
    expect(
      screen.queryByText("No staff records for this organisation yet.")
    ).not.toBeInTheDocument();
  });

  it("uses the same no-access wording when the API says the organisation is not visible", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA, GMS],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(
      screen.getByRole("heading", { name: "No access to this organisation" })
    ).toBeInTheDocument();
    expect(screen.queryByText(GAA.name)).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's list without reading any staff", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GMS],
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(
      screen.getByRole("heading", { name: "No access to this organisation" })
    ).toBeInTheDocument();
    expect(screen.queryByText(GAA.name)).not.toBeInTheDocument();
    expect(loadOrganisationStaff).not.toHaveBeenCalled();
  });

  it("shows the no-access state, and reads no staff, when the person has no organisations", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [],
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(screen.getByText("No HR access yet")).toBeInTheDocument();
    expect(loadOrganisationStaff).not.toHaveBeenCalled();
  });

  it("says the organisation could not load when the organisation list fails, and reads no staff", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({ ok: false });
    render(await OrganisationStaffPage(params("gaa")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load this organisation just now"
    );
    expect(loadOrganisationStaff).not.toHaveBeenCalled();
  });

  it("offers Add staff, naming the active grades, to an administrator", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({ ok: true, staff: [] });
    render(await OrganisationStaffPage(params("gaa")));

    expect(loadOrganisationGrades).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(
      screen.getByText("Add staff", { selector: "summary span" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toBeRequired();
    expect(
      screen.getByRole("option", { name: "dep-1 — Officer" })
    ).toBeInTheDocument();
  });

  it("hides Add staff, and does not read grades, when the API refuses the list", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(loadOrganisationGrades).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Email address")).not.toBeInTheDocument();
  });

  it("still lists staff, without Add staff, when the grades cannot be read", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA],
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await OrganisationStaffPage(params("gaa")));

    expect(screen.getByText("1 staff record")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Needs attention 0" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Email address")).not.toBeInTheDocument();
  });
  it("keeps the person and grade when the department names cannot be read", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA],
    });
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await OrganisationStaffPage(params("gaa")));

    const table = within(screen.getByRole("table", { name: "Staff" }));
    expect(table.getByRole("link", { name: ADA_LINK })).toBeInTheDocument();
    expect(table.getByText("Officer")).toBeInTheDocument();
    expect(table.queryByText("Meteorology")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Department" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Needs attention 0" })
    ).toBeInTheDocument();
  });
});
