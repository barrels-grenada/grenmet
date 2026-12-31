import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import StaffRecordPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(),
}));
vi.mock("@/lib/hr-job-roles", () => ({
  jobRolesOffered: vi.fn(async () => false),
}));
vi.mock("@/lib/hr-setup", () => ({
  loadSetupDepartments: vi.fn(),
}));
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadStaffRecord: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/staff/[userId]/actions", () => ({
  changeStatusAction: vi.fn(),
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
const SUPERVISOR_ID = "66666666-6666-4666-8666-666666666666";
const ADA_ID = "44444444-4444-4444-8444-444444444444";
const ADA = {
  user_id: ADA_ID,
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
  employment_type: "FULL_TIME" as const,
  start_date: "2019-03-04",
  continuous_service_date: "2019-03-04",
  probation_end_date: null,
  probation_completed_date: null,
  service_details_source: "Personnel file, 2019",
  supervisor_id: SUPERVISOR_ID,
  staff_approval_ready: true,
  department_name: "Air Traffic Services",
  grade_label: "Officer II",
  supervisor_name: "Sam Supervisor",
  end_date: null,
  employment_status: "ACTIVE" as const,
};

const NOT_ADMIN_NOTICE = /Staff records are for HR administrators/u;
const UNAVAILABLE = /We could not load this staff record just now/u;

function params(orgSlug: string, userId: string) {
  return { params: Promise.resolve({ orgSlug, userId }) };
}

function givenOrganisations(
  organisations: (typeof GAA | typeof GMS)[] = [GAA, GMS]
) {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations,
  });
}

beforeEach(() => {
  vi.mocked(loadSetupDepartments)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      departments: [
        { id: "dep-1", code: "ats", name: "Air Traffic Services" },
      ] as never,
    });
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadStaffRecord).mockReset();
  vi.mocked(loadOrganisationGrades)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      grades: [
        {
          id: "grade-1",
          department_id: "dep-1",
          label: "Officer II",
          is_active: true,
        },
      ] as never,
    });
});

describe("staff record (/<orgSlug>/staff/<userId>)", () => {
  it("shows one person's record with the names the API resolved and empty facts as not set", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({ ok: true, record: ADA });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(
      screen.getByRole("heading", { level: 1, name: "Ada Example" })
    ).toBeInTheDocument();
    // Read with the id from the person's own organisation, after the slug check.
    expect(loadStaffRecord).toHaveBeenCalledWith("tok-1", GAA.id, ADA_ID);

    const account = within(
      screen.getByRole("heading", { name: "Account" })
        .parentElement as HTMLElement
    );
    expect(account.getByText("ada@example.com")).toBeInTheDocument();
    expect(account.getByText("Approved")).toBeInTheDocument();
    const job = within(
      screen.getByRole("heading", { name: "Job" }).parentElement as HTMLElement
    );
    expect(job.getByText("Air Traffic Services")).toBeInTheDocument();
    expect(job.getByText("Officer II")).toBeInTheDocument();
    expect(job.getByText("Full time")).toBeInTheDocument();
    expect(job.getByText("4 March 2019")).toBeInTheDocument();
    expect(job.getByText("Sam Supervisor")).toBeInTheDocument();
    expect(job.getByText("E-100")).toBeInTheDocument();

    const more = screen.getByText("More details", { selector: "summary" });
    fireEvent.click(more);
    const service = within(more.parentElement as HTMLElement);
    expect(service.getByText("Enabled")).toBeInTheDocument();
    expect(service.getByText("Confirmed")).toBeInTheDocument();
    expect(service.getByText("Ready")).toBeInTheDocument();
    expect(service.getByText("Active")).toBeInTheDocument();
    expect(service.getByText("4 March 2019")).toBeInTheDocument();
    expect(service.getByText("Personnel file, 2019")).toBeInTheDocument();
    expect(service.getAllByText("Not set")).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Staff" })).toHaveAttribute(
      "href",
      "/gaa/staff"
    );
  });

  it("puts the first warning before Job, then Account", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: { ...ADA, email_verified: false },
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    const warning = screen.getByText("Email not confirmed");
    const job = screen.getByRole("heading", { name: "Job" });
    const account = screen.getByRole("heading", { name: "Account" });
    expect(warning.compareDocumentPosition(job)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(job.compareDocumentPosition(account)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    const edit = screen.getByText("Edit", { selector: "summary" });
    fireEvent.click(edit);
    expect(edit.parentElement).toHaveAttribute("open");
    expect(
      screen.getByRole("button", { name: "Save status" })
    ).toBeInTheDocument();
  });

  it("shows the last day of employment and the ended status for someone who has left", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: {
        ...ADA,
        end_date: "2026-11-30",
        status: "inactive",
        employment_ready: false,
        employment_status: "TERMINATED",
      },
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(screen.getByText("30 November 2026")).toBeInTheDocument();
    expect(screen.getByText("Staff credential withdrawn")).toBeInTheDocument();
    expect(screen.getAllByText("Ended").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Employment status")).toHaveValue(
      "TERMINATED"
    );
  });

  it("does not end the employment of someone whose account was deleted", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      // The credential is revoked, the employment is still active.
      record: { ...ADA, account_active: false, status: "inactive" },
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(screen.getByText("Staff credential withdrawn")).toBeInTheDocument();
    const account = screen.getByRole("heading", { name: "Account" });
    expect(account.parentElement).not.toHaveTextContent("Staff access");
    expect(screen.getByLabelText("Employment status")).toHaveValue("ACTIVE");
  });

  it("does not guess the access of an offboarded person whose account is active again", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: { ...ADA, account_active: true, status: "inactive" },
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(screen.getByText("Staff credential withdrawn")).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    expect(screen.queryByText("Staff access")).toBeNull();
  });

  it.each(["INACTIVE", "TERMINATED"] as const)(
    "never calls a full record incomplete when the employment is %s",
    async (employment_status) => {
      givenOrganisations();
      vi.mocked(loadStaffRecord).mockResolvedValue({
        ok: true,
        // What the API sends: "draft" covers an employment that is not active.
        record: {
          ...ADA,
          employment_ready: false,
          employment_status,
          status: "draft",
        },
      });
      render(await StaffRecordPage(params("gaa", ADA_ID)));
      expect(screen.getByText("Employment not active")).toBeInTheDocument();
      expect(screen.getByText("Ready")).toBeInTheDocument();
      expect(screen.queryByText("Incomplete")).not.toBeInTheDocument();
    }
  );

  it("distinguishes incomplete HR details from active employment", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: {
        ...ADA,
        employee_number: null,
        employment_ready: false,
        status: "draft",
      },
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(screen.getByText("No employee number set")).toBeInTheDocument();
    expect(screen.getByLabelText("Employment status")).toHaveValue("ACTIVE");
  });

  it("says a supervisor who is not on this staff list is set, without showing a raw id", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: { ...ADA, supervisor_name: null },
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(
      screen.getByText("set (not on this staff list)")
    ).toBeInTheDocument();
    expect(screen.queryByText(SUPERVISOR_ID)).not.toBeInTheDocument();
  });

  it("says no record was found when the API does not know the id, and never shows an empty record", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(
      screen.getByRole("heading", { name: "No staff record found" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to the staff list" })
    ).toHaveAttribute("href", "/gaa/staff");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("explains that records are for HR administrators when the API refuses, without an alert", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(screen.getByText(NOT_ADMIN_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says the record could not load when the read fails, and never shows an empty record", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(screen.getByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(
      screen.queryByRole("heading", { name: "No staff record found" })
    ).not.toBeInTheDocument();
  });

  it("uses the no-access wording for a slug outside the person's list, and never reads the record", async () => {
    givenOrganisations();
    render(await StaffRecordPage(params("elsewhere", ADA_ID)));

    expect(
      screen.getByRole("heading", { name: "No access to this organisation" })
    ).toBeInTheDocument();
    expect(loadStaffRecord).not.toHaveBeenCalled();
  });

  it("shows the no-access page when the person has no HR organisations, without reading the record", async () => {
    givenOrganisations([]);
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(
      screen.queryByRole("heading", { name: "Ada Example" })
    ).not.toBeInTheDocument();
    expect(loadStaffRecord).not.toHaveBeenCalled();
  });

  it("says the organisation could not load when the organisation list fails, and reads nothing", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({ ok: false });
    render(await StaffRecordPage(params("gaa", ADA_ID)));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load this organisation just now."
    );
    expect(loadStaffRecord).not.toHaveBeenCalled();
  });

  it("offers the edit forms with the person's current values, and leaves the move form out when grades cannot load", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({ ok: true, record: ADA });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(screen.getByLabelText("Employment status")).toHaveValue("ACTIVE");
    expect(screen.getByLabelText("Department and grade")).toHaveValue(
      "grade-1"
    );
    expect(
      screen.queryByText("This record is read-only.", { exact: false })
    ).toBeNull();
  });

  it("names each grade's department in the picker, never its id", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({ ok: true, record: ADA });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(
      screen.getByRole("option", { name: "Air Traffic Services — Officer II" })
    ).toBeInTheDocument();
    expect(screen.queryByText("dep-1", { exact: false })).toBeNull();
  });

  it("shows the grade label alone when the departments cannot be read", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({ ok: true, record: ADA });
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(
      screen.getByRole("option", { name: "Officer II" })
    ).toBeInTheDocument();
    expect(screen.queryByText("dep-1", { exact: false })).toBeNull();
  });

  it("leaves the move form out when the grades cannot be read", async () => {
    givenOrganisations();
    vi.mocked(loadStaffRecord).mockResolvedValue({ ok: true, record: ADA });
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await StaffRecordPage(params("gaa", ADA_ID)));
    expect(screen.getByLabelText("Employment status")).toBeInTheDocument();
    expect(screen.queryByLabelText("Department and grade")).toBeNull();
  });
});
