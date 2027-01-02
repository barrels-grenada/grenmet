import { fireEvent, render, screen, within } from "@testing-library/react";
import { isValidElement } from "react";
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
const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/hr-job-roles", () => ({
  jobRolesOffered: vi.fn(async () => false),
}));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadOrganisationStaff: vi.fn(),
  loadStaffRecord: vi.fn(),
}));
vi.mock("./actions", () => ({ addStaffAction: vi.fn() }));
vi.mock("./[userId]/actions", () => ({
  changeStatusAction: vi.fn(),
  correctEmploymentAction: vi.fn(),
  moveStaffAction: vi.fn(),
}));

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

function params(orgSlug: string, record?: string) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve({ record }),
  };
}

beforeEach(() => {
  replace.mockReset();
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
  });

  it.each([
    ["a phone", false],
    ["a wide screen", true],
  ])("reads no record when only the list is opened on %s", async (_, wide) => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      addEventListener: vi.fn(),
      matches: wide,
      media,
      removeEventListener: vi.fn(),
    }));
    try {
      vi.mocked(loadMyOrganisations).mockResolvedValue({
        ok: true,
        organisations: [GAA],
      });
      vi.mocked(loadOrganisationStaff).mockResolvedValue({
        ok: true,
        staff: [ADA, PENDING],
      });
      render(await OrganisationStaffPage({ params: params("gaa").params }));

      expect(loadStaffRecord).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      expect(screen.queryByRole("article")).toBeNull();
      expect(screen.getByText("Choose a person.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: ADA_LINK })).not.toHaveAttribute(
        "aria-current"
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the open record when a new person comes first in the list", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [PENDING, ADA],
    });
    render(await OrganisationStaffPage(params("gaa", ADA.user_id)));
    expect(loadStaffRecord).toHaveBeenCalledExactlyOnceWith(
      "tok-1",
      GAA.id,
      ADA.user_id
    );
    expect(screen.getByRole("article", { name: ADA.name })).toBeInTheDocument();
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
    await OrganisationStaffPage(params("gaa", "unknown"));
    expect(loadStaffRecord).not.toHaveBeenCalled();

    await OrganisationStaffPage(params("gaa", PENDING.user_id));
    expect(loadStaffRecord).toHaveBeenCalledExactlyOnceWith(
      "tok-1",
      GAA.id,
      PENDING.user_id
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

  it("shows all departments when the selected department is unavailable", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA, PENDING],
    });
    const { rerender } = render(await OrganisationStaffPage(params("gaa")));
    const table = within(screen.getByRole("table", { name: "Staff" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Department" }), {
      target: { value: "dep-1" },
    });
    expect(table.queryByRole("link", { name: BEN_LINK })).toBeNull();

    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    rerender(await OrganisationStaffPage(params("gaa")));

    expect(screen.queryByRole("combobox", { name: "Department" })).toBeNull();
    expect(table.getByRole("link", { name: ADA_LINK })).toBeInTheDocument();
    expect(table.getByRole("link", { name: BEN_LINK })).toBeInTheDocument();
  });

  it("keeps an unsaved grade choice when the search hides the record", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: true,
      staff: [ADA, PENDING],
    });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: true,
      grades: [GRADE, { ...GRADE, id: "grade-2", label: "Senior Officer" }],
    });
    render(await OrganisationStaffPage(params("gaa", ADA.user_id)));
    const record = () =>
      within(screen.getByRole("article", { name: ADA.name }));
    const edit = record().getByText("Edit", { selector: "summary" });
    fireEvent.click(edit);
    const grade = record().getByRole("combobox", {
      name: "Department and grade",
    });
    expect(grade).toHaveValue("grade-1");
    fireEvent.change(grade, { target: { value: "grade-2" } });

    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: PENDING.name } });
    expect(screen.queryByRole("heading", { name: ADA.name })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });

    expect(
      record().getByRole("combobox", { name: "Department and grade" })
    ).toHaveValue("grade-2");
  });

  it("keeps an unselected person's service facts out of the directory props", async () => {
    const serviceSource = "Unselected staff source for this test";
    const staff = [
      ADA,
      {
        ...PENDING,
        service_details_source: serviceSource,
        continuous_service_date: "2020-08-10",
        supervisor_id: ADA.user_id,
      },
    ];
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({ ok: true, staff });

    const page = await OrganisationStaffPage(params("gaa", ADA.user_id));
    const list: unknown = page.props.children;
    if (!isValidElement<{ staff: unknown }>(list)) {
      throw new Error("Expected the staff directory");
    }
    const sent = JSON.stringify(list.props.staff);
    expect(sent).not.toContain(serviceSource);
    expect(sent).not.toContain("continuous_service_date");
    expect(sent).not.toContain("supervisor_id");
    expect(loadStaffRecord).toHaveBeenCalledExactlyOnceWith(
      "tok-1",
      GAA.id,
      ADA.user_id
    );

    render(page);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: PENDING.email },
    });
    const table = within(screen.getByRole("table", { name: "Staff" }));
    expect(table.getAllByRole("link")).toHaveLength(1);
    expect(table.getByRole("link", { name: BEN_LINK })).toBeInTheDocument();
  });

  it("counts an active person with missing details and excludes an ended person", async () => {
    const incomplete = {
      ...ADA,
      employee_number: null,
      employment_ready: false,
      status: "draft",
    };
    const staff = [
      { ...incomplete, employment_status: "TERMINATED" as const },
      {
        ...incomplete,
        name: PENDING.name,
        user_id: PENDING.user_id,
        employment_status: "ACTIVE" as const,
      },
    ];
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    vi.mocked(loadOrganisationStaff).mockResolvedValue({ ok: true, staff });
    render(await OrganisationStaffPage(params("gaa")));

    fireEvent.click(screen.getByRole("button", { name: "Needs attention 1" }));
    const table = within(screen.getByRole("table", { name: "Staff" }));
    expect(table.queryByRole("link", { name: ADA_LINK })).toBeNull();
    expect(table.getByRole("link", { name: BEN_LINK })).toHaveTextContent(
      "No employee number set"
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
