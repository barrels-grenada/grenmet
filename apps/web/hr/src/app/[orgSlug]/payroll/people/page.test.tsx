import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadPayProfiles } from "@/lib/hr-payroll-setup";
import { loadPayCalendars, loadPayDepartments } from "@/lib/hr-payroll-work";
import PayPeoplePage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/hr-access", async (original) => ({
  ...(await original<typeof import("@/lib/hr-access")>()),
  loadMyPermissionKeys: vi.fn(),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-payroll-setup", () => ({ loadPayProfiles: vi.fn() }));
vi.mock("@/lib/hr-payroll-work", () => ({
  loadPayCalendars: vi.fn(),
  loadPayDepartments: vi.fn(),
}));

const PAGES = /Page 1 of 2/u;
const NO_ACCESS = /You have no access to pay profiles/u;

function person(id: string, name: string, more: object = {}) {
  return {
    calendar_id: null,
    calendar_override_reason: null,
    department_id: "met",
    effective_shift_worker: true,
    employee_name: name,
    employee_number: null,
    payroll_reference: null,
    shift_worker: null,
    user_id: id,
    ...more,
  };
}

function people(...rows: object[]) {
  vi.mocked(loadPayProfiles).mockResolvedValue({
    data: { people: rows, reasonVisible: false },
    ok: true,
  } as never);
}

function holds(...keys: string[]) {
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    forEveryone: new Set(keys),
    keys: new Set(keys),
    ok: true,
  });
}

function open(query: Record<string, string> = {}) {
  return PayPeoplePage({
    params: Promise.resolve({ orgSlug: "gaa" }),
    searchParams: Promise.resolve(query),
  });
}

beforeEach(() => {
  holds("hr.payroll.prepare");
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      { id: "gaa-id", name: "Airports", scope: "ALL", slug: "gaa" },
    ],
  });
  vi.mocked(loadPayCalendars).mockResolvedValue({
    data: { data: [{ id: "c1", name: "Monthly" }] },
    ok: true,
  } as never);
  vi.mocked(loadPayDepartments).mockResolvedValue({
    data: {
      data: [
        {
          department_id: "met",
          department_name: "Met Office",
          shift_worker_default: true,
        },
      ],
    },
    ok: true,
  });
  people(
    person("p1", "Pat Example", {
      calendar_id: "c1",
      payroll_reference: "A-7",
    }),
    person("me", "My Self")
  );
});

describe("people in payroll", () => {
  it("shows each person, with a form for everybody but oneself", async () => {
    render(await open());
    const [pat, me] = within(
      screen.getByRole("list", { name: "People" })
    ).getAllByRole("listitem");
    expect(pat).toHaveTextContent(
      "Monthly, shift worker, payroll reference A-7"
    );
    expect(pat).toHaveTextContent("As the department (shift worker)");
    expect(pat).toHaveTextContent("Left empty, it stays.");
    expect(me).toHaveTextContent("Somebody else changes your own.");
    expect(me).not.toHaveTextContent("Change it");
  });

  it("finds somebody by a payroll reference", async () => {
    render(await open({ q: "a-7" }));
    const list = within(screen.getByRole("list", { name: "People" }));
    expect(list.getAllByRole("listitem")).toHaveLength(1);
  });

  it("pages a long list", async () => {
    people(
      ...Array.from({ length: 26 }, (_, i) => person(`p${i}`, `Person ${i}`))
    );
    render(await open());
    expect(screen.getByText(PAGES)).toBeInTheDocument();
  });

  it("only reads for somebody who may not prepare payroll", async () => {
    holds("hr.payroll.read.department");
    render(await open());
    expect(screen.queryByText("Change it")).not.toBeInTheDocument();
    expect(screen.getByText("Pat Example")).toBeInTheDocument();
  });

  it("only reads for somebody who prepares payroll for one department", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue({
      forEveryone: new Set(),
      keys: new Set(["hr.payroll.prepare"]),
      ok: true,
    });
    render(await open());
    expect(screen.queryByText("Change it")).not.toBeInTheDocument();
  });

  it("offers no form for a person while the calendars are missing", async () => {
    vi.mocked(loadPayCalendars).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await open());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the pay calendars"
    );
    expect(
      within(screen.getByRole("list", { name: "People" })).queryByText(
        "Change it"
      )
    ).not.toBeInTheDocument();
  });

  it("explains a refusal", async () => {
    vi.mocked(loadPayProfiles).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await open());
    expect(screen.getByText(NO_ACCESS)).toBeInTheDocument();
  });
});
