import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadApprovalDetails, loadApprovals } from "@/lib/hr-approvals";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import RequestPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/hr-approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-approvals")>()),
  loadApprovalDetails: vi.fn(),
  loadApprovals: vi.fn(),
}));
vi.mock("../actions", () => ({ decideRequestAction: vi.fn() }));
vi.mock("../punches/actions", () => ({ decidePunchAction: vi.fn() }));

const NOT_WAITING = /not waiting for you/u;
const BEFORE_DECIDING = /Refresh the page before you\s+decide/u;
const ITEM = {
  department_name: "Operations",
  entity_id: "e-1",
  entity_type: "attendance_correction",
  instance_id: "i-1",
  requester_name: "Test Person",
  step_id: "s-1",
  submitted_at: "2026-12-10T02:00:00Z",
  workflow_type: "TIMESHEET",
};

const open = async (instanceId: string, step?: string) =>
  render(
    await RequestPage({
      params: Promise.resolve({ instanceId, orgSlug: "gaa" }),
      searchParams: Promise.resolve({ step }),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "ALL", slug: "gaa" }],
  });
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    keys: new Set(["workflow.instance.action"]),
    ok: true,
  });
  vi.mocked(loadApprovals).mockResolvedValue({
    ok: true,
    value: [ITEM as never],
  });
  vi.mocked(loadApprovalDetails).mockResolvedValue({
    kind: "attendance",
    load: {
      ok: true,
      value: {
        corrections: [
          {
            arrived_at: "2026-12-09T10:05:00Z",
            break_minutes: 30,
            departed_at: "2026-12-09T18:00:00Z",
            id: "c-1",
            reason: "Forgot to clock in",
            review_status: "PENDING",
          },
        ],
        current: {
          arrived_at: null,
          break_minutes: 0,
          employee_name: "Test Person",
          shift_code: "M",
          shift_date: "2026-12-09",
        },
      } as never,
    },
  });
});

it("shows what the correction changes, in Grenada time, with every decision", async () => {
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    keys: new Set([
      "timesheet.review.reject",
      "timesheet.review.return",
      "workflow.instance.action",
    ]),
    ok: true,
  });
  await open("i-1", "s-1");
  expect(screen.getByText("Forgot to clock in")).toBeInTheDocument();
  expect(screen.getByText("9 December at 06:05")).toBeInTheDocument();
  expect(screen.getByText("Sent 9 December at 22:00")).toBeInTheDocument();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent)
  ).toEqual(["Approve", "Decline", "Return to author"]);
});

it("offers only what the person's keys allow", async () => {
  await open("i-1");
  expect(
    screen.getAllByRole("button").map((button) => button.textContent)
  ).toEqual(["Approve"]);
});

it("shows nothing of a request or step that is not in the person's own list", async () => {
  const first = await open("someone-elses");
  expect(screen.getByText(NOT_WAITING)).toBeInTheDocument();
  first.unmount();
  await open("i-1", "other-step");
  expect(screen.getByText(NOT_WAITING)).toBeInTheDocument();
  expect(loadApprovalDetails).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
});

it("warns when the details could not be read", async () => {
  vi.mocked(loadApprovalDetails).mockResolvedValue({
    kind: "attendance",
    load: { ok: false, reason: "unavailable" },
  });
  await open("i-1");
  expect(screen.getByRole("alert")).toHaveTextContent(BEFORE_DECIDING);
});
