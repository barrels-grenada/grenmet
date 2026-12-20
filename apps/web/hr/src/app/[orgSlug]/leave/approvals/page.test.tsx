import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadLeaveApprovals } from "@/lib/hr-leave-approvals";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import LeaveApprovalsPage from "./page";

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
vi.mock("@/lib/hr-leave-approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-leave-approvals")>()),
  loadLeaveApprovals: vi.fn(),
}));
vi.mock("./actions", () => ({ decideLeaveAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const REQUESTER = /Vacation for Test Person/u;
const NOTHING = /No leave is waiting/u;
const NOT_INCLUDED = /does not include approving leave/u;
const NO_ORG = /No access to this organisation/u;
const RECORDED = /Mark recorded/u;
const APPROVE = /Approve/u;
const DECLINE = /Decline/u;
const OPERATIONS = /Operations/u;
const COULD_NOT = /could not load the leave waiting/u;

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
  leave_type: "VACATION",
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
  vi.mocked(loadLeaveApprovals)
    .mockReset()
    .mockResolvedValue({ ok: true, items: [ITEM as never] });
});

describe("leave approvals (/<orgSlug>/leave/approvals)", () => {
  it("shows a fixed confirmation after a decision, and ignores other text", async () => {
    render(await LeaveApprovalsPage(params("gaa", "approved")));
    expect(screen.getByRole("status").textContent).toBe("Leave approved.");
    cleanup();
    render(await LeaveApprovalsPage(params("gaa", "<b>hello</b>")));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("offers only the recording action on a recording step", async () => {
    vi.mocked(loadLeaveApprovals).mockResolvedValue({
      ok: true,
      items: [{ ...ITEM, purpose: "RECORDING", is_required: false } as never],
    });
    render(await LeaveApprovalsPage(params("gaa")));
    expect(screen.getByRole("button", { name: RECORDED })).toBeTruthy();
    expect(screen.queryByRole("button", { name: DECLINE })).toBeNull();
  });

  it("lists each request with Approve and Decline", async () => {
    render(await LeaveApprovalsPage(params("gaa")));
    expect(screen.getByText(REQUESTER)).toBeTruthy();
    expect(screen.getByText(OPERATIONS)).toBeTruthy();
    expect(screen.getByRole("button", { name: APPROVE })).toBeTruthy();
    expect(screen.getByRole("button", { name: DECLINE })).toBeTruthy();
  });

  it("says so when nothing is waiting", async () => {
    vi.mocked(loadLeaveApprovals).mockResolvedValue({ ok: true, items: [] });
    render(await LeaveApprovalsPage(params("gaa")));
    expect(screen.getByText(NOTHING)).toBeTruthy();
  });

  it("does not read or draw anything for a person without the key", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue(keys("roster.view"));
    render(await LeaveApprovalsPage(params("gaa")));
    expect(screen.getByText(NOT_INCLUDED)).toBeTruthy();
    expect(loadLeaveApprovals).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
  });

  it("fails closed when the keys cannot be read", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue({ ok: false });
    render(await LeaveApprovalsPage(params("gaa")));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(loadLeaveApprovals).not.toHaveBeenCalled();
  });

  it("shows the no-access wording for a foreign organisation", async () => {
    render(await LeaveApprovalsPage(params("other")));
    expect(screen.getByText(NO_ORG)).toBeTruthy();
    expect(loadLeaveApprovals).not.toHaveBeenCalled();
  });

  it("shows a failed read as an alert, not as an empty list", async () => {
    vi.mocked(loadLeaveApprovals).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await LeaveApprovalsPage(params("gaa")));
    expect(screen.getByRole("alert").textContent).toMatch(COULD_NOT);
    expect(screen.queryByText(NOTHING)).toBeNull();
  });
});
