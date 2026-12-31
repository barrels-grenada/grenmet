import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadApprovals } from "@/lib/hr-approvals";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import ApprovalsPage from "./page";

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
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/hr-approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-approvals")>()),
  loadApprovals: vi.fn(),
}));
vi.mock("./punches/actions", () => ({ decidePunchAction: vi.fn() }));
vi.mock("./actions", () => ({ decideRequestAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const REQUESTER = /Vacation for Test Person/u;
const NOTHING = /Nothing is waiting/u;
const NOT_INCLUDED = /does not include approving requests/u;
const NO_ORG = /No access to this organisation/u;
const RECORDED = /Mark recorded/u;
const APPROVE = /Approve/u;
const DECLINE = /Decline/u;
const OPERATIONS = /Operations/u;
const COULD_NOT = /could not load the requests waiting/u;

function params(orgSlug: string, done?: string) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve({ done }),
  };
}

function keys(...held: string[]) {
  return { ok: true as const, keys: new Set(held) };
}

const ITEM = {
  instance_id: "33333333-3333-4333-8333-333333333333",
  step_id: "44444444-4444-4444-8444-444444444444",
  requester_name: "Test Person",
  submitted_at: "2026-12-10T10:00:00Z",
  department_name: "Operations",
  entity_id: "55555555-5555-4555-8555-555555555555",
  entity_type: "leave_request",
  leave_type: "VACATION",
  workflow_type: "LEAVE_REQUEST",
  starts_on: "2026-12-21",
  ends_on: "2026-12-24",
  days: "4",
};

beforeEach(() => {
  vi.mocked(loadMyOrganisations)
    .mockReset()
    .mockResolvedValue({ ok: true, organisations: [GAA] });
  vi.mocked(loadMyPermissionKeys)
    .mockReset()
    .mockResolvedValue(keys("workflow.instance.action"));
  vi.mocked(loadApprovals)
    .mockReset()
    .mockResolvedValue({ ok: true, value: [ITEM as never] });
});

describe("approvals (/<orgSlug>/approvals)", () => {
  it("shows a fixed confirmation after a decision, and ignores other text", async () => {
    render(await ApprovalsPage(params("gaa", "approved")));
    expect(screen.getByRole("status").textContent).toBe("Approved.");
    cleanup();
    render(await ApprovalsPage(params("gaa", "<b>hello</b>")));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("offers only the recording action on a recording step", async () => {
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: true,
      value: [{ ...ITEM, purpose: "RECORDING", is_required: false } as never],
    });
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByRole("button", { name: RECORDED })).toBeTruthy();
    expect(screen.queryByRole("button", { name: DECLINE })).toBeNull();
  });

  it("lists each request with Approve and Decline", async () => {
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByText(REQUESTER)).toBeTruthy();
    expect(screen.getByText(OPERATIONS)).toBeTruthy();
    expect(screen.getByRole("button", { name: APPROVE })).toBeTruthy();
    expect(screen.getByRole("button", { name: DECLINE })).toBeTruthy();
  });

  it("says so when nothing is waiting", async () => {
    vi.mocked(loadApprovals).mockResolvedValue({ ok: true, value: [] });
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByText(NOTHING)).toBeTruthy();
  });

  it("does not read or draw anything for a person without the key", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue(keys("roster.view"));
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByText(NOT_INCLUDED)).toBeTruthy();
    expect(loadApprovals).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
  });

  it("fails closed when the keys cannot be read", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue({ ok: false });
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(loadApprovals).not.toHaveBeenCalled();
  });

  it("shows the no-access wording for a foreign organisation", async () => {
    render(await ApprovalsPage(params("other")));
    expect(screen.getByText(NO_ORG)).toBeTruthy();
    expect(loadApprovals).not.toHaveBeenCalled();
  });

  it("shows a failed read as an alert, not as an empty list", async () => {
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByRole("alert").textContent).toMatch(COULD_NOT);
    expect(screen.queryByText(NOTHING)).toBeNull();
  });

  it("opens the other kinds first, and sends payroll to its own page", async () => {
    const other = (workflow_type: string, entity_type: string, id: string) =>
      ({ ...ITEM, entity_type, instance_id: id, workflow_type }) as never;
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: true,
      value: [
        other("SHIFT_SWAP", "shift_swap", "swap"),
        other("PAYROLL_RUN", "pay_period", "pay"),
      ],
    });
    render(await ApprovalsPage(params("gaa")));
    expect(
      screen.getByRole("link", { name: "Open Shift exchange from Test Person" })
    ).toHaveAttribute("href", `/gaa/approvals/swap?step=${ITEM.step_id}`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"))
        .filter((href) => href?.includes("/payroll/"))
    ).toEqual([`/gaa/payroll/${ITEM.entity_id}`]);
  });

  it("links to the phone punches only for somebody who reviews them", async () => {
    render(await ApprovalsPage(params("gaa")));
    expect(screen.queryByRole("link", { name: "Phone punches" })).toBeNull();
    cleanup();
    vi.mocked(loadMyPermissionKeys).mockResolvedValue(
      keys("workflow.instance.action", "attendance.punches.reject")
    );
    render(await ApprovalsPage(params("gaa")));
    expect(screen.getByRole("link", { name: "Phone punches" })).toHaveAttribute(
      "href",
      "/gaa/approvals/punches"
    );
  });
});
