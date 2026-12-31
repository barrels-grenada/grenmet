import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import {
  findParking,
  loadDepartmentParking,
  loadMyPhone,
} from "@/lib/hr-parking";
import { loadRosterDepartments } from "@/lib/hr-roster";
import ChangeParkingPage from "../me/parking/[permitId]/page";
import NewParkingPage from "../me/parking/new/page";
import ParkingPage from "./page";

const ME = "22222222-2222-4222-8222-222222222222";
const ANA = "33333333-3333-4333-8333-333333333333";
const PERMIT = "44444444-4444-4444-8444-444444444444";
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
  slug: "gaa",
};
const DOWN = { ok: false, reason: "unavailable" } as const;
const NO = { ok: false, reason: "not-granted" } as const;

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/hr-co-approvers", () => ({ loadCoApproverChoices: vi.fn() }));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-my-signature", () => ({ loadMySignature: vi.fn() }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-roster", () => ({ loadRosterDepartments: vi.fn() }));
vi.mock("@/lib/hr-parking", () => ({
  findParking: vi.fn(),
  loadDepartmentParking: vi.fn(),
  loadMyPhone: vi.fn(),
  PARKING_PAGE_SIZE: 20,
}));
vi.mock("@/app/[orgSlug]/me/parking/actions", () => ({
  saveParkingAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/parking/actions", () => ({
  issueDecalAction: vi.fn(),
}));

function permit(overrides: Record<string, unknown> = {}) {
  return {
    action_requested: "NEW_PERMIT",
    company_name: "Fuel Ltd",
    department_id: "met",
    id: PERMIT,
    issued_at: null,
    phone: "4735550111",
    status: "APPROVED",
    submitted_by_user_id: ME,
    updated_at: "t1",
    user_id: ME,
    vehicle_insurance_expiry_date: "2027-03-01",
    vehicle_registration_no: "PA 1234",
    ...overrides,
  };
}

function props<T extends object>(params: T, search: object = {}) {
  return {
    params: Promise.resolve({ orgSlug: "gaa", ...params }),
    searchParams: Promise.resolve(search),
  };
}

function lists(...data: unknown[]) {
  vi.mocked(loadDepartmentParking).mockResolvedValue({
    ok: true,
    value: { count: data.length, data } as never,
  });
}

function found(value: unknown) {
  vi.mocked(findParking).mockResolvedValue({ ok: true, value: value as never });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadRosterDepartments).mockResolvedValue({
    ok: true,
    value: [
      { id: "met", name: "Met Office" },
      { id: "ops", name: "Operations" },
    ] as never,
  });
  vi.mocked(loadCoApproverChoices).mockResolvedValue({
    choices: [{ name: "Ana Bee", userId: ANA }],
    ok: true,
  });
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    keys: new Set(["parking.permit.issue"]),
    ok: true,
  });
  vi.mocked(loadMyEmployment).mockResolvedValue({
    employment: {
      department_id: "met",
      department_name: "Met Office",
    } as never,
    ok: true,
  });
  vi.mocked(loadMySignature).mockResolvedValue({ ok: true, signature: null });
  vi.mocked(loadMyPhone).mockResolvedValue("4735550100");
  lists();
  found(null);
});

it("lists a department's applications by name, with a decal form for the approved", async () => {
  lists(
    permit({ user_id: ANA }),
    permit({ id: "p2", status: "SUBMITTED", vehicle_registration_no: "PB 2" }),
    permit({
      id: "p3",
      decal_number: "D-3",
      issued_at: "2026-12-01T10:00:00Z",
      vehicle_registration_no: "PC 3",
    })
  );
  render(await ParkingPage(props({}, { department: "ops", page: "2" })));
  expect(loadDepartmentParking).toHaveBeenCalledWith("tok-1", "ops", 2);
  const rows = within(
    screen.getByRole("list", { name: "Parking applications" })
  ).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("PA 1234 · Ana Bee");
  expect(rows[1]).toHaveTextContent("no longer in this department");
  expect(
    screen.getAllByRole("form").map((form) => form.getAttribute("aria-label"))
  ).toEqual(["Give out the decal for PA 1234"]);
});

it("hides the decal form from somebody without the key", async () => {
  lists(permit());
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    keys: new Set(["parking.permit.read.department"]),
    ok: true,
  });
  render(await ParkingPage(props({})));
  expect(screen.getByText("Decal not issued")).toBeInTheDocument();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
});

it("falls back to the first department for a foreign one", async () => {
  render(await ParkingPage(props({}, { department: "secret" })));
  expect(loadDepartmentParking).toHaveBeenCalledWith("tok-1", "met", 1);
});

it("tells a refusal and a failure from an empty list", async () => {
  vi.mocked(loadDepartmentParking).mockResolvedValue(NO);
  const { unmount } = render(await ParkingPage(props({})));
  expect(screen.getByRole("alert")).toHaveTextContent("You cannot see");
  unmount();
  vi.mocked(loadRosterDepartments).mockResolvedValue(DOWN as never);
  render(await ParkingPage(props({})));
  expect(screen.getByRole("alert")).toHaveTextContent("could not load");
});

it("fills in what is known for a new application", async () => {
  render(await NewParkingPage(props({})));
  expect(screen.getByLabelText("Phone (optional)")).toHaveValue("4735550100");
  expect(screen.getByLabelText("Company (optional)")).toHaveValue(GAA.name);
  expect(
    screen.getByRole("heading", { name: "Conditions you sign" })
  ).toBeInTheDocument();
  // Without a saved signature it can only be kept as a draft.
  expect(screen.getByRole("button", { name: "Sign and send" })).toHaveAttribute(
    "aria-disabled",
    "true"
  );
  expect(
    screen.getByRole("button", { name: "Save as a draft" })
  ).not.toHaveAttribute("aria-disabled", "true");
});

it("renews an own permit as a new application", async () => {
  found(permit());
  const { container, unmount } = render(
    await NewParkingPage(props({}, { renew: PERMIT }))
  );
  expect(screen.getByLabelText("What are you asking for?")).toHaveValue(
    "ANNUAL_RENEWAL"
  );
  expect(screen.getByLabelText("Vehicle registration number")).toHaveValue(
    "PA 1234"
  );
  expect(container.querySelector('input[name="permit_id"]')).toHaveValue("");
  unmount();
  found(permit({ user_id: ANA }));
  render(await NewParkingPage(props({}, { renew: PERMIT })));
  expect(screen.getByLabelText("Vehicle registration number")).toHaveValue("");
});

it("opens a returned application with the reason, and nothing that was sent", async () => {
  found(permit({ returned_reason: "No insurance", status: "RETURNED" }));
  const { container, unmount } = render(
    await ChangeParkingPage(props({ permitId: PERMIT }))
  );
  expect(
    screen.getByText("This application came back to you: No insurance")
  ).toBeInTheDocument();
  expect(container.querySelector('input[name="shown_at"]')).toHaveValue("t1");
  unmount();
  found(permit({ status: "SUBMITTED" }));
  render(await ChangeParkingPage(props({ permitId: PERMIT })));
  expect(
    screen.getByText(
      "This application cannot be changed here. It may have been sent already."
    )
  ).toBeInTheDocument();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
});
