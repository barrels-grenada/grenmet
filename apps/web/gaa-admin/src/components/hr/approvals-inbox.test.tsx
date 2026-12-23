import type { WorkflowInboxItem } from "@barrelsgd/api-client";
import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ApprovalsInbox } from "./approvals-inbox";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const BASE = "http://localhost";
const INBOX_URL = `${BASE}/api/v1/hr/workflows/instances/inbox`;
const ACTION_URL = `${BASE}/api/v1/hr/workflows/instances/:id/actions`;

const ITEM: WorkflowInboxItem = {
  instance_id: "i1",
  workflow_type: "LEAVE_REQUEST",
  entity_type: "leave_request",
  entity_id: "e1",
  department_id: "dept_met",
  requested_by_user_id: "u1",
  requester_name: "Grove Example07",
  submitted_at: "2026-07-06T09:40:00Z",
  current_step_order: 1,
  step_is_named: false,
  step_id: "s1",
  is_required: true,
  purpose: "APPROVAL",
  label: "Approval",
};

let inbox = [ITEM];
let actionBodies: unknown[] = [];
const server = setupServer(
  http.get(INBOX_URL, () =>
    HttpResponse.json({ data: inbox, count: inbox.length })
  ),
  http.post(ACTION_URL, async ({ request }) => {
    actionBodies.push(await request.json());
    inbox = [];
    return HttpResponse.json({ id: "i1" });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  inbox = [ITEM];
  actionBodies = [];
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderInbox(Inbox = ApprovalsInbox) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Inbox />
    </QueryClientProvider>
  );
}

// Grenada is behind UTC and Auckland ahead of it, so each catches the other mistake.
describe.each(["Pacific/Auckland", "America/Grenada"])(
  "ApprovalsInbox leave dates in %s",
  (zone) => {
    let Inbox: typeof ApprovalsInbox;
    beforeEach(async () => {
      vi.stubEnv("TZ", zone);
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
      // The date format is made when its module loads: load it in this zone.
      vi.resetModules();
      const client = await import("@barrelsgd/api-client");
      client.configureApiClient({ baseURL: BASE });
      ({ ApprovalsInbox: Inbox } = await import("./approvals-inbox"));
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("shows both years and the requested days in the cell", async () => {
      inbox = [
        {
          ...ITEM,
          leave_type: "VACATION",
          starts_on: "2026-12-31",
          ends_on: "2027-01-04",
          days: "2.00",
        },
      ];
      renderInbox(Inbox);
      expect(
        await screen.findByRole("cell", {
          name: "Leave request Vacation · 31 Dec 2026 to 4 Jan 2027 · 2 days",
        })
      ).toBeVisible();
    });

    it.each([
      ["1.00", "1 day"],
      ["0.50", "half a day"],
    ])("shows one date for %s and no medical details", async (days, label) => {
      const request = {
        ...ITEM,
        leave_type: "SICK",
        starts_on: "2027-01-04",
        ends_on: "2027-01-04",
        days,
        reason: "Private reason",
        medical_details: "Private details",
      };
      inbox = [request];
      renderInbox(Inbox);
      expect(
        await screen.findByRole("cell", {
          name: `Leave request Sick leave · 4 Jan 2027 · ${label}`,
        })
      ).toBeVisible();
      expect(screen.getByRole("table")).not.toHaveTextContent("Private");
    });
  }
);

describe("ApprovalsInbox returning a request", () => {
  it("asks for a reason and does not return without one", async () => {
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Return" }));
    expect(await screen.findByText("Return this request?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Return to author" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Give a reason");
    expect(actionBodies).toEqual([]);
  });

  it("treats a reason of only spaces as missing", async () => {
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Return" }));
    fireEvent.change(await screen.findByLabelText("Reason for returning"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Return to author" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Give a reason");
    expect(actionBodies).toEqual([]);
  });

  it("sends the reason with the return action", async () => {
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Return" }));
    fireEvent.change(await screen.findByLabelText("Reason for returning"), {
      target: { value: "  Dates clash with the roster  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Return to author" }));
    await waitFor(() => expect(actionBodies).toHaveLength(1));
    expect(actionBodies[0]).toMatchObject({
      action: "RETURN",
      step_id: "s1",
      comments: "Dates clash with the roster",
    });
  });

  it("rejects without asking for a reason", async () => {
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    await waitFor(() => expect(actionBodies).toHaveLength(1));
    expect(actionBodies[0]).toMatchObject({ action: "REJECT" });
  });
});

describe("ApprovalsInbox payroll periods", () => {
  it("sends the approver to the payroll page instead of approving here", async () => {
    inbox = [
      {
        ...ITEM,
        instance_id: "i9",
        workflow_type: "PAYROLL_RUN",
        entity_type: "pay_period",
        entity_id: "period-1",
      },
    ];
    renderInbox();
    const link = await screen.findByRole("link", { name: "Open in payroll" });
    expect(link).toHaveAttribute("href", "/hr/payroll/period-1");
    expect(screen.getByText("Payroll inputs")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("ApprovalsInbox approving against roster rules", () => {
  it("shows the warnings and resends the approval with the reason", async () => {
    server.use(
      http.post(ACTION_URL, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        actionBodies.push(body);
        if (!body.rule_override_reason) {
          return HttpResponse.json(
            {
              detail: "1 roster rule warning: give a reason to save anyway",
              code: "ROSTER_RULE_WARNINGS",
              context: "LEAVE",
              violations: [
                {
                  code: "MAX_WEEKLY_HOURS",
                  user_id: "u1",
                  start_date: "2026-07-05",
                  end_date: "2026-07-11",
                  observed: "48.00",
                  limit: "40.00",
                  detail:
                    "48.00 h in the week (Sunday to Saturday); maximum is 40 h",
                },
              ],
            },
            { status: 409 }
          );
        }
        inbox = [];
        return HttpResponse.json({ id: "i1" });
      })
    );
    renderInbox();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const warnings = await screen.findByRole("list", { name: "Rule warnings" });
    expect(warnings).toHaveTextContent("Grove Example07");
    expect(warnings).toHaveTextContent("Weekly hours over limit");
    fireEvent.change(screen.getByLabelText("Reason for saving anyway"), {
      target: { value: "Leave withdrawn at the officer's request" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue anyway" }));
    await waitFor(() => expect(actionBodies).toHaveLength(2));
    expect(actionBodies[0]).toEqual({ action: "APPROVE", step_id: "s1" });
    expect(actionBodies[1]).toEqual({
      action: "APPROVE",
      step_id: "s1",
      rule_override_reason: "Leave withdrawn at the officer's request",
    });
  });
});
