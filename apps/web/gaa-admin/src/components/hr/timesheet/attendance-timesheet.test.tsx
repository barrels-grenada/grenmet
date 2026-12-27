import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AttendanceReview } from "./attendance-review";
import { AttendanceTimesheet, localDateTime } from "./attendance-timesheet";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const BASE = "http://localhost";
const EMPLOYEE_SHIFT = /2026-09-26 · N · Test Employee/u;
const WEEK_LABEL = /Sunday 2026-09-20 to Saturday 2026-09-26/u;
const SCHEDULE_LABEL = /Scheduled 2026-09-26 22:00 to 2026-09-27 06:00/u;
const TRY_AGAIN = /Try again in a minute/u;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u;
const PDF_LABEL = /^Download weekly time sheet \(PDF\)$/u;
const GRENADA_OFFSET = /-04:00$/u;
const SHIFT_LABEL = /2026-09-26 · N/u;
const ACTUAL_HOURS_LABEL =
  /Elapsed 8.00 h; break 30 min; recorded work 7.50 h/u;
const APPROVED_ABSENCE_LABEL = /absent · approved schedule exception/u;
const SHIFT = {
  roster_assignment_id: "assignment-1",
  user_id: "employee-1",
  employee_name: "Test Employee",
  department_id: "gms",
  shift_date: "2026-09-26",
  shift_code: "N",
  scheduled_start: "2026-09-27T02:00:00Z",
  scheduled_end: "2026-09-27T10:00:00Z",
  attendance_id: null,
  arrived_at: null,
  departed_at: null,
  break_minutes: 0,
  actual_hours: null,
  elapsed_hours: null,
  revision: 0,
  notes: null,
  workflow_instance_id: null,
  review_status: null,
};
const WEEK = {
  period_start: "2026-09-20",
  period_end: "2026-09-26",
  shifts: [SHIFT],
  approved_hours: "0.00",
  recorded_hours: "0.00",
};
const server = setupServer(
  http.get(`${BASE}/api/v1/hr/attendance/week`, () => HttpResponse.json(WEEK))
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
function renderUi(children = <AttendanceTimesheet />) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  );
}

describe("AttendanceTimesheet", () => {
  it("shows approved absence without inventing actual attendance", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/attendance/week`, () =>
        HttpResponse.json({
          ...WEEK,
          shifts: [{ ...SHIFT, availability: "ABSENT" }],
        })
      )
    );
    renderUi();
    expect(await screen.findByText(APPROVED_ABSENCE_LABEL)).toBeInTheDocument();
    expect(screen.getByLabelText("Arrival")).toHaveValue("");
    expect(screen.getByLabelText("Departure")).toHaveValue("");
    expect(screen.getByText(SCHEDULE_LABEL)).toBeInTheDocument();
  });

  it("shows published schedule without inventing arrival and keeps Saturday night in its week", async () => {
    renderUi();
    expect(await screen.findByText(EMPLOYEE_SHIFT)).toBeInTheDocument();
    expect(screen.getByLabelText("Arrival")).toHaveValue("");
    expect(screen.getByLabelText("Departure")).toHaveValue("");
    expect(screen.getByText(WEEK_LABEL)).toBeInTheDocument();
    expect(screen.getByText(SCHEDULE_LABEL)).toBeInTheDocument();
  });

  it("says why the weekly PDF was refused to a page of another account", async () => {
    const asked: string[] = [];
    server.use(
      http.get(`${BASE}/api/v1/hr/attendance/week/pdf`, ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("day") ?? "");
        return HttpResponse.json(
          { code: "account_changed", detail: "Not loaded: Ben is signed in" },
          { status: 412 }
        );
      })
    );
    renderUi();
    fireEvent.click(await screen.findByRole("button", { name: PDF_LABEL }));
    expect(
      await screen.findByText("Not loaded: Ben is signed in")
    ).toBeVisible();
    expect(asked).toEqual([expect.stringMatching(ISO_DAY)]);
  });

  it("asks to try a failed weekly PDF again, for the week it was asked for only", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/attendance/week/pdf`, () =>
        HttpResponse.json({}, { status: 503 })
      )
    );
    renderUi();
    fireEvent.click(await screen.findByRole("button", { name: PDF_LABEL }));
    expect(await screen.findByText(TRY_AGAIN)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Week containing"), {
      target: { value: "2026-09-15" },
    });
    expect(
      await screen.findByRole("button", { name: PDF_LABEL })
    ).toBeEnabled();
    expect(screen.queryByText(TRY_AGAIN)).toBeNull();
  });

  it("marks arrival now and immediately saves it with Grenada timezone", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put(`${BASE}/api/v1/hr/attendance`, async ({ request }) => {
        const body = await request.json();
        bodies.push(body);
        return HttpResponse.json({
          ...SHIFT,
          attendance_id: "attendance-1",
          revision: 1,
        });
      })
    );
    renderUi();
    await userEvent.click(
      await screen.findByRole("button", { name: "Mark arrival now" })
    );
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({
      roster_assignment_id: "assignment-1",
      expected_revision: 0,
      arrived_at: expect.stringMatching(GRENADA_OFFSET),
      departed_at: null,
    });
  });

  it("saves completed shift then submits the returned revision for supervisor review", async () => {
    const saved: unknown[] = [];
    const submitted: unknown[] = [];
    server.use(
      http.put(`${BASE}/api/v1/hr/attendance`, async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json({
          ...SHIFT,
          attendance_id: "attendance-1",
          revision: 1,
        });
      }),
      http.post(
        `${BASE}/api/v1/hr/attendance/attendance-1/submit`,
        async ({ request }) => {
          submitted.push(await request.json());
          return HttpResponse.json({
            ...SHIFT,
            attendance_id: "attendance-1",
            revision: 1,
            review_status: "PENDING",
          });
        }
      )
    );
    renderUi();
    await screen.findByText(SHIFT_LABEL);
    fireEvent.change(screen.getByLabelText("Arrival"), {
      target: { value: "2026-09-26T22:00" },
    });
    fireEvent.change(screen.getByLabelText("Departure"), {
      target: { value: "2026-09-27T06:00" },
    });
    fireEvent.change(screen.getByLabelText("Break minutes"), {
      target: { value: "30" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Submit shift for review" })
    );
    await waitFor(() => expect(submitted).toEqual([{ expected_revision: 1 }]));
    expect(saved[0]).toMatchObject({
      arrived_at: "2026-09-26T22:00:00-04:00",
      departed_at: "2026-09-27T06:00:00-04:00",
      break_minutes: 30,
    });
  });

  it("asks for a reason when the submission breaks a roster rule, then resends it", async () => {
    const submitted: Record<string, unknown>[] = [];
    server.use(
      http.put(`${BASE}/api/v1/hr/attendance`, () =>
        HttpResponse.json({
          ...SHIFT,
          attendance_id: "attendance-1",
          revision: 1,
        })
      ),
      http.post(
        `${BASE}/api/v1/hr/attendance/attendance-1/submit`,
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          submitted.push(body);
          if (!body.rule_override_reason) {
            return HttpResponse.json(
              {
                detail: "1 roster rule warning: give a reason to save anyway",
                code: "ROSTER_RULE_WARNINGS",
                context: "ATTENDANCE",
                violations: [
                  {
                    code: "MAX_DAILY_HOURS",
                    user_id: "employee-1",
                    start_date: "2026-09-26",
                    end_date: "2026-09-26",
                    observed: "11.00",
                    limit: "8.00",
                    detail: "11.00 h on the day; maximum is 8 h",
                  },
                ],
              },
              { status: 409 }
            );
          }
          return HttpResponse.json({
            ...SHIFT,
            attendance_id: "attendance-1",
            revision: 1,
            review_status: "PENDING",
          });
        }
      )
    );
    renderUi();
    await screen.findByText(SHIFT_LABEL);
    fireEvent.change(screen.getByLabelText("Arrival"), {
      target: { value: "2026-09-26T22:00" },
    });
    fireEvent.change(screen.getByLabelText("Departure"), {
      target: { value: "2026-09-27T09:00" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Submit shift for review" })
    );
    const warnings = await screen.findByRole("list", { name: "Rule warnings" });
    expect(warnings).toHaveTextContent("Test Employee");
    expect(warnings).toHaveTextContent("Daily hours over limit");
    fireEvent.change(screen.getByLabelText("Reason for saving anyway"), {
      target: { value: "Relief officer delayed by weather" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Approve anyway" })
    );
    await waitFor(() => expect(submitted).toHaveLength(2));
    expect(submitted[1]).toEqual({
      expected_revision: 1,
      rule_override_reason: "Relief officer delayed by weather",
    });
  });

  it("shows server validation detail", async () => {
    server.use(
      http.put(`${BASE}/api/v1/hr/attendance`, () =>
        HttpResponse.json(
          { detail: "Departure must follow arrival within 24 hours" },
          { status: 400 }
        )
      )
    );
    renderUi();
    await screen.findByText(SHIFT_LABEL);
    fireEvent.change(screen.getByLabelText("Arrival"), {
      target: { value: "2026-09-26T22:00" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Save attendance" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Departure must follow arrival within 24 hours"
    );
  });

  it("requires a correction reason and preserves approved time until supervisor review", async () => {
    const correctionBodies: unknown[] = [];
    server.use(
      http.get(`${BASE}/api/v1/hr/attendance/week`, () =>
        HttpResponse.json({
          ...WEEK,
          shifts: [
            {
              ...SHIFT,
              attendance_id: "attendance-1",
              arrived_at: "2026-09-27T02:00:00Z",
              departed_at: "2026-09-27T10:00:00Z",
              revision: 1,
              review_status: "APPROVED",
            },
          ],
        })
      ),
      http.post(
        `${BASE}/api/v1/hr/attendance/attendance-1/corrections`,
        async ({ request }) => {
          correctionBodies.push(await request.json());
          return HttpResponse.json({ id: "correction-1" });
        }
      )
    );
    renderUi();
    await userEvent.click(
      await screen.findByRole("button", { name: "Propose time correction" })
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Send correction for review" })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Explain why");
    fireEvent.change(screen.getByLabelText("Departure"), {
      target: { value: "2026-09-27T05:30" },
    });
    await userEvent.type(
      screen.getByLabelText("Correction reason"),
      "Forgot to mark departure"
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Send correction for review" })
    );
    await waitFor(() => expect(correctionBodies).toHaveLength(1));
    expect(correctionBodies[0]).toMatchObject({
      reason: "Forgot to mark departure",
      expected_revision: 1,
      departed_at: "2026-09-27T05:30:00-04:00",
    });
  });

  describe("held for roster rule warnings", () => {
    const WARNING_409 = {
      detail: "1 roster rule warning: give a reason to save anyway",
      code: "ROSTER_RULE_WARNINGS",
      context: "ATTENDANCE",
      violations: [
        {
          code: "MAX_DAILY_HOURS",
          user_id: "employee-1",
          start_date: "2026-09-26",
          end_date: "2026-09-26",
          observed: "11.00",
          limit: "8.00",
          detail: "11.00 h on the day; maximum is 8 h",
        },
      ],
    };
    const SUBMIT_URL = `${BASE}/api/v1/hr/attendance/attendance-1/submit`;
    const CORRECTION_URL = `${BASE}/api/v1/hr/attendance/attendance-1/corrections`;

    interface Calls {
      corrections: Record<string, unknown>[];
      saves: number;
      submits: Record<string, unknown>[];
      weeks: number;
    }

    /** Submits and corrections are held (409) until a reason is sent; with one
     *  they succeed, or fail with a 500 when `resend` is "fail". */
    function hold(resend: "ok" | "fail" = "ok", approved = false): Calls {
      const calls: Calls = { weeks: 0, saves: 0, submits: [], corrections: [] };
      const recorded = approved
        ? {
            ...SHIFT,
            attendance_id: "attendance-1",
            arrived_at: "2026-09-27T02:00:00Z",
            departed_at: "2026-09-27T10:00:00Z",
            revision: 1,
            review_status: "APPROVED",
          }
        : SHIFT;
      const answer = (body: Record<string, unknown>) => {
        if (!body.rule_override_reason)
          return HttpResponse.json(WARNING_409, { status: 409 });
        if (resend === "fail")
          return HttpResponse.json({ detail: "Down" }, { status: 500 });
        return HttpResponse.json({ id: "ok" });
      };
      server.use(
        http.get(`${BASE}/api/v1/hr/attendance/week`, () => {
          calls.weeks += 1;
          return HttpResponse.json({ ...WEEK, shifts: [recorded] });
        }),
        http.put(`${BASE}/api/v1/hr/attendance`, () => {
          calls.saves += 1;
          return HttpResponse.json({
            ...SHIFT,
            attendance_id: "attendance-1",
            revision: 1,
          });
        }),
        http.post(SUBMIT_URL, async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          calls.submits.push(body);
          return answer(body);
        }),
        http.post(CORRECTION_URL, async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          calls.corrections.push(body);
          return answer(body);
        })
      );
      return calls;
    }

    async function fillAndSubmit() {
      await screen.findByText(SHIFT_LABEL);
      fireEvent.change(screen.getByLabelText("Arrival"), {
        target: { value: "2026-09-26T22:00" },
      });
      fireEvent.change(screen.getByLabelText("Departure"), {
        target: { value: "2026-09-27T09:00" },
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Submit shift for review" })
      );
      await screen.findByRole("list", { name: "Rule warnings" });
    }

    it("Cancel closes the dialog, refreshes the shift, keeps the typed times and sends nothing more", async () => {
      const calls = hold();
      renderUi();
      await fillAndSubmit();
      const weeksBefore = calls.weeks;

      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("list", { name: "Rule warnings" })
        ).not.toBeInTheDocument()
      );
      await waitFor(() => expect(calls.weeks).toBeGreaterThan(weeksBefore));
      expect(screen.getByLabelText("Departure")).toHaveValue(
        "2026-09-27T09:00"
      );
      expect(calls.saves).toBe(1);
      expect(calls.submits).toHaveLength(1);
    });

    it("a failed resend closes the dialog, shows the failure and keeps the typed reason", async () => {
      hold("fail");
      renderUi();
      await fillAndSubmit();
      fireEvent.change(screen.getByLabelText("Reason for saving anyway"), {
        target: { value: "Relief officer delayed" },
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Approve anyway" })
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("list", { name: "Rule warnings" })
        ).not.toBeInTheDocument()
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "The server did not answer. Check whether it was saved before you try again."
      );

      await userEvent.click(
        screen.getByRole("button", { name: "Submit shift for review" })
      );
      await screen.findByRole("list", { name: "Rule warnings" });
      expect(screen.getByLabelText("Reason for saving anyway")).toHaveValue(
        "Relief officer delayed"
      );
    });

    it("asks for a reason when a correction breaks a roster rule, then resends it", async () => {
      const calls = hold("ok", true);
      renderUi();
      await userEvent.click(
        await screen.findByRole("button", { name: "Propose time correction" })
      );
      fireEvent.change(screen.getByLabelText("Departure"), {
        target: { value: "2026-09-27T09:00" },
      });
      await userEvent.type(
        screen.getByLabelText("Correction reason"),
        "Stayed on for the storm"
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Send correction for review" })
      );
      const warnings = await screen.findByRole("list", {
        name: "Rule warnings",
      });
      expect(warnings).toHaveTextContent("Test Employee");

      fireEvent.change(screen.getByLabelText("Reason for saving anyway"), {
        target: { value: "Storm coverage approved by the manager" },
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Approve anyway" })
      );
      await waitFor(() => expect(calls.corrections).toHaveLength(2));
      expect(calls.corrections[1]).toMatchObject({
        reason: "Stayed on for the storm",
        rule_override_reason: "Storm coverage approved by the manager",
      });
      expect(calls.corrections[0]).not.toHaveProperty("rule_override_reason");
    });

    it("Cancel on a correction warning sends nothing more and keeps the form", async () => {
      const calls = hold("ok", true);
      renderUi();
      await userEvent.click(
        await screen.findByRole("button", { name: "Propose time correction" })
      );
      fireEvent.change(screen.getByLabelText("Departure"), {
        target: { value: "2026-09-27T09:00" },
      });
      await userEvent.type(screen.getByLabelText("Correction reason"), "Storm");
      await userEvent.click(
        screen.getByRole("button", { name: "Send correction for review" })
      );
      await screen.findByRole("list", { name: "Rule warnings" });
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("list", { name: "Rule warnings" })
        ).not.toBeInTheDocument()
      );
      expect(screen.getByLabelText("Correction reason")).toHaveValue("Storm");
      expect(calls.corrections).toHaveLength(1);
    });
  });

  it("loads actual attendance and correction reason on supervisor review disclosure", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/attendance/review`, () =>
        HttpResponse.json({
          current: {
            ...SHIFT,
            arrived_at: "2026-09-27T02:00:00Z",
            departed_at: "2026-09-27T10:00:00Z",
            break_minutes: 30,
            elapsed_hours: "8.00",
            actual_hours: "7.50",
          },
          corrections: [
            {
              id: "correction-1",
              arrived_at: "2026-09-27T02:00:00Z",
              departed_at: "2026-09-27T09:30:00Z",
              break_minutes: 30,
              reason: "Forgot to mark departure",
              review_status: "PENDING",
            },
          ],
        })
      )
    );
    renderUi(<AttendanceReview correction entityId="correction-1" />);
    await userEvent.click(
      screen.getByRole("button", { name: "Review attendance details" })
    );
    expect(
      await screen.findByText("Reason: Forgot to mark departure")
    ).toBeInTheDocument();
    expect(screen.getByText(ACTUAL_HOURS_LABEL)).toBeInTheDocument();
  });

  it("formats UTC punches in Grenada rather than the browser timezone", () => {
    expect(localDateTime("2026-09-27T02:00:00Z")).toBe("2026-09-26T22:00");
  });
});
