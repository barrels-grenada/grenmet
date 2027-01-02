import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadPayTables } from "@/lib/hr-payroll-config";
import PayTablesPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/hr-access", async (original) => ({
  ...(await original<typeof import("@/lib/hr-access")>()),
  loadMyPermissionKeys: vi.fn(),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-payroll-config", () => ({ loadPayTables: vi.fn() }));

const NO_ACCESS = /You have no access to/u;
const GAA = {
  id: "gaa-id",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const params = (
  orgSlug: string,
  searchParams: Record<string, string> = {}
) => ({
  params: Promise.resolve({ orgSlug }),
  searchParams: Promise.resolve(searchParams),
});
const ok = <T,>(data: T) => ({ ok: true as const, data });
const provenance = {
  created_by_name: "Sam Creator",
  created_by_user_id: "u1",
  confirmed_by_name: null,
  confirmed_by_user_id: null,
  confirmed_at: null,
};

function holds(...keys: string[]) {
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    forEveryone: new Set(keys),
    keys: new Set(keys),
    ok: true,
    superuser: false,
  });
}

beforeEach(() => {
  holds();
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadPayTables).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("pay tables (/<orgSlug>/payroll/tables)", () => {
  it("shows tables, provenance and named enrolments", async () => {
    vi.mocked(loadPayTables).mockResolvedValue({
      tables: ok({
        tax_tables: [
          {
            ...provenance,
            id: "t1",
            name: "Income tax 2026",
            rule_state: "PROVISIONAL",
            annual_allowance_minor: 1_800_000,
            effective_from: "2026-01-01",
            bands: [{ sort_order: 1, rate: "0.1000" }],
          },
        ],
        social_insurance: [],
        deduction_types: [
          {
            ...provenance,
            id: "d1",
            name: "Union dues",
            employee_amount_minor: 2500,
            kind: "FIXED",
            rule_state: "CONFIRMED",
            requires_authorisation: true,
            effective_from: "2026-01-01",
          },
        ],
      }),
      enrolments: ok({
        data: [
          {
            id: "e1",
            user_id: "u9",
            deduction_type_id: "d1",
            effective_from: "2026-02-01",
            authorised_at: null,
            authorisation_reference: null,
            employee_confirmed_at: null,
          },
        ],
      }),
      profiles: ok({ data: [{ user_id: "u9", employee_name: "Pat Example" }] }),
    } as never);
    render(await PayTablesPage(params("gaa")));
    const tax = within(
      screen.getByRole("list", { name: "Income tax tables" })
    ).getByRole("listitem");
    expect(tax).toHaveTextContent("Provisional");
    expect(tax).toHaveTextContent("Bands: 10% on everything.");
    expect(tax).toHaveTextContent("Created by Sam Creator, not confirmed");
    const enrolment = within(
      screen.getByRole("list", { name: "Employee deductions" })
    ).getByRole("listitem");
    expect(enrolment).toHaveTextContent("Pat Example");
    expect(enrolment).toHaveTextContent("Union dues");
    expect(enrolment).toHaveTextContent("Not authorised yet");
  });

  it("offers to confirm a table, never one that the person made", async () => {
    const table = {
      ...provenance,
      annual_allowance_minor: 0,
      bands: [],
      effective_from: "2026-01-01",
      rule_state: "PROVISIONAL",
    };
    vi.mocked(loadPayTables).mockResolvedValue({
      tables: ok({
        tax_tables: [
          { ...table, id: "t1", name: "Of Sam" },
          { ...table, created_by_user_id: "me", id: "t2", name: "Own" },
        ],
        social_insurance: [],
        deduction_types: [],
      }),
      enrolments: ok({ data: [] }),
      profiles: ok({ data: [] }),
    } as never);
    holds("hr.payroll.tables.confirm");
    render(await PayTablesPage(params("gaa")));
    const [sam, own] = within(
      screen.getByRole("list", { name: "Income tax tables" })
    ).getAllByRole("listitem");
    expect(sam).toHaveTextContent("Confirm this table");
    expect(own).not.toHaveTextContent("Confirm this table");
    expect(own).toHaveTextContent("somebody else confirms it");
    expect(
      screen.queryByText("Add an income tax table")
    ).not.toBeInTheDocument();
  });

  it("explains a refusal and shows no empty list", async () => {
    const refused = { ok: false as const, reason: "not-granted" as const };
    vi.mocked(loadPayTables).mockResolvedValue({
      tables: refused,
      enrolments: refused,
      profiles: refused,
    });
    render(await PayTablesPage(params("gaa")));
    expect(screen.getAllByText(NO_ACCESS)).toHaveLength(2);
    expect(screen.queryByText("Nothing saved yet.")).not.toBeInTheDocument();
  });

  it("shows an alert when the tables read fails", async () => {
    const down = { ok: false as const, reason: "unavailable" as const };
    vi.mocked(loadPayTables).mockResolvedValue({
      tables: down,
      enrolments: ok({ data: [] }),
      profiles: down,
    });
    render(await PayTablesPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load pay tables"
    );
  });

  it("asks for a code when the tables need a step-up", async () => {
    vi.mocked(loadPayTables).mockResolvedValue({
      tables: { ok: false, reason: "step-up" },
      enrolments: { ok: false, reason: "step-up" },
      profiles: { ok: false, reason: "not-granted" },
    });
    render(await PayTablesPage(params("gaa")));
    expect(
      screen.getByRole("heading", { name: "Confirm it's you" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Authenticator code")).toBeRequired();
  });

  it("refuses a foreign slug without reading", async () => {
    render(await PayTablesPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadPayTables).not.toHaveBeenCalled();
  });
});
