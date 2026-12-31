import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  loadOrganisationGrades,
  loadOrganisationStaff,
  loadStaffRecord,
} from "@/lib/hr-staff";
import ManageStaffPage from "./page";

vi.mock("./actions", () => ({
  approveStaffAction: vi.fn(),
  endAccessAction: vi.fn(),
  saveSupervisorAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/staff/waiting/actions", () => ({
  addWaitingAction: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadOrganisationStaff: vi.fn(),
  loadStaffRecord: vi.fn(),
}));

const DOWN = { ok: false, reason: "unavailable" } as never;
const END = { name: "End staff access" };

function person(values: Record<string, unknown> = {}) {
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: {
      department_id: "ops",
      email: "ada@example.com",
      grade_id: "g-1",
      name: "Ada",
      number: "GAA-1",
      registration_pending: false,
      status: "ready",
      user_id: "u-1",
      ...values,
    },
  } as never);
}

const open = async () =>
  render(
    await ManageStaffPage({
      params: Promise.resolve({ orgSlug: "gaa", userId: "u-1" }),
    })
  );

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "ALL", slug: "gaa" }],
  });
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    grades: [],
    ok: true,
  } as never);
  vi.mocked(loadSetupDepartments).mockResolvedValue({
    departments: [],
    ok: true,
  } as never);
  vi.mocked(loadOrganisationStaff).mockResolvedValue({ ok: true, staff: [] });
  person();
});

it("offers the supervisor and the end of access to somebody on the staff", async () => {
  await open();
  expect(
    screen.getByRole("combobox", { name: "Supervisor" })
  ).toBeInTheDocument();
  expect(screen.getByRole("button", END)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  ["TERMINATED", 0],
  ["ACTIVE", 1],
])(
  "when access has ended and the employment is %s, offers to end it %i times",
  async (employment_status, times) => {
    person({ employment_status, status: "inactive" });
    await open();
    expect(screen.queryAllByRole("button", END)).toHaveLength(times);
    expect(screen.queryByRole("combobox")).toBeNull();
  }
);

it("does not offer to end access that somebody never had", async () => {
  person({ number: "", registration_pending: true, status: "draft" });
  await open();
  expect(screen.queryByRole("button", END)).toBeNull();
  expect(screen.getByText("Ada has no staff access yet.")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Approve staff access" })
  ).toBeInTheDocument();
});

it("says that the staff list did not load, not that there is nobody", async () => {
  vi.mocked(loadOrganisationStaff).mockResolvedValue(DOWN);
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("the staff list");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByRole("button", END)).toBeInTheDocument();
});

it("says that the grades did not load when somebody waits", async () => {
  vi.mocked(loadOrganisationGrades).mockResolvedValue(DOWN);
  person({ registration_pending: true });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("departments and grades");
  expect(
    screen.queryByRole("button", { name: "Approve staff access" })
  ).toBeNull();
});
