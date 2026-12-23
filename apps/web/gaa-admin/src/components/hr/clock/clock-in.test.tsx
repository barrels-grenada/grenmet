import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ClockIn } from "./clock-in";

const BASE = "http://localhost";
const CLOCK_URL = `${BASE}/api/v1/hr/attendance/clock`;
const BUTTON = { name: "Clock in or out" };
const PRESS_KEY = /^[A-Za-z0-9._:-]{8,100}$/u;
const ATTENDANCE = {
  roster_assignment_id: "a1",
  user_id: "u1",
  employee_name: "Grove Example07",
  department_id: "dept_met",
  shift_date: "2026-07-06",
  shift_code: "M",
  scheduled_start: "2026-07-06T09:30:00Z",
  scheduled_end: "2026-07-06T18:00:00Z",
  arrived_at: "2026-07-06T09:40:00Z",
  departed_at: null,
};

const PUNCH = {
  id: "p1",
  user_id: "u1",
  department_id: "dept_met",
  roster_assignment_id: "a1",
  kind: "ARRIVE",
  punched_at: "2026-07-06T09:40:00Z",
  status: "PENDING",
  reviewed_by_user_id: null,
  reviewed_at: null,
  review_note: null,
};

let sentBody: unknown;
const server = setupServer(
  http.post(CLOCK_URL, async ({ request }) => {
    sentBody = await request.json();
    return HttpResponse.json({
      action: "ARRIVED",
      site_name: "Main gate",
      attendance: ATTENDANCE,
      punch: PUNCH,
      late_minutes: 10,
      early_departure_minutes: 0,
      overtime_minutes: 0,
    });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  sentBody = undefined;
  sessionStorage.clear();
});
afterAll(() => server.close());

function renderClock(initialCode?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ClockIn initialCode={initialCode} />
    </QueryClientProvider>
  );
}

describe("ClockIn", () => {
  it("sends the scanned code and shows a pending arrival as sent for approval", async () => {
    renderClock("scanned-code-123");
    expect(screen.queryByLabelText("Clock point code")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", BUTTON));
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(sentBody).toEqual({
      idempotency_key: expect.stringMatching(PRESS_KEY),
      token: "scanned-code-123",
    });
    expect(result).toHaveTextContent("Arrival sent for approval");
    expect(result).not.toHaveTextContent("Arrival recorded");
    expect(result).toHaveTextContent("supervisor needs to approve");
    expect(result).toHaveTextContent("Main gate");
    expect(result).toHaveTextContent("10 min after the shift start");
  });

  it("shows an approved punch as recorded", async () => {
    server.use(
      http.post(CLOCK_URL, () =>
        HttpResponse.json({
          action: "ARRIVED",
          site_name: "Main gate",
          attendance: ATTENDANCE,
          punch: { ...PUNCH, status: "APPROVED" },
        })
      )
    );
    renderClock("scanned-code-123");
    fireEvent.click(screen.getByRole("button", BUTTON));
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(result).toHaveTextContent("Arrival recorded");
    expect(result).not.toHaveTextContent("supervisor needs to approve");
  });

  it("shows a rejected punch with its reason", async () => {
    server.use(
      http.post(CLOCK_URL, () =>
        HttpResponse.json({
          action: "DEPARTED",
          site_name: "Main gate",
          attendance: ATTENDANCE,
          punch: {
            ...PUNCH,
            kind: "DEPART",
            status: "REJECTED",
            review_note: "Wrong site",
          },
        })
      )
    );
    renderClock("scanned-code-123");
    fireEvent.click(screen.getByRole("button", BUTTON));
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(result).toHaveTextContent("Departure rejected");
    expect(result).toHaveTextContent("Reason: Wrong site");
  });

  it("falls back to a neutral headline without a punch", async () => {
    server.use(
      http.post(CLOCK_URL, () =>
        HttpResponse.json({
          action: "ARRIVED",
          site_name: "Main gate",
          attendance: ATTENDANCE,
        })
      )
    );
    renderClock("scanned-code-123");
    fireEvent.click(screen.getByRole("button", BUTTON));
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(result).toHaveTextContent("Arrival received");
    expect(result).not.toHaveTextContent("undefined");
  });

  it("falls back to a neutral headline for an unknown status", async () => {
    server.use(
      http.post(CLOCK_URL, () =>
        HttpResponse.json({
          action: "DEPARTED",
          site_name: "Main gate",
          attendance: ATTENDANCE,
          punch: { ...PUNCH, status: "ON_HOLD" },
        })
      )
    );
    renderClock("scanned-code-123");
    fireEvent.click(screen.getByRole("button", BUTTON));
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(result).toHaveTextContent("Departure received");
  });

  it("asks for a typed code when none was scanned and blocks short codes", () => {
    renderClock();
    const button = screen.getByRole("button", BUTTON);
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Clock point code"), {
      target: { value: "typed-code-456" },
    });
    expect(button).toBeEnabled();
  });

  it("explains a missing rostered shift", async () => {
    server.use(
      http.post(CLOCK_URL, () =>
        HttpResponse.json({ detail: "none" }, { status: 409 })
      )
    );
    renderClock("scanned-code-123");
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "no rostered shift"
    );
  });

  it("says to wait after a punch at another clock point", async () => {
    server.use(
      http.post(CLOCK_URL, () =>
        HttpResponse.json(
          { code: "clocked_elsewhere_recently", detail: "x" },
          { status: 409 }
        )
      )
    );
    renderClock("scanned-code-123");
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wait a minute");
  });

  /**
   * The API's rule, whatever time passed (within 48 hours): a known key answers
   * with its own punch, a new key while a shift is open is a departure.
   */
  function register() {
    const punches = new Map<string, string>();
    const seen: string[] = [];
    let losing: "answer" | "request" | "refuse" | null = null;
    server.use(
      http.post(CLOCK_URL, async ({ request }) => {
        const body = (await request.json()) as { idempotency_key: string };
        const key = body.idempotency_key;
        seen.push(key);
        if (losing === "request") return HttpResponse.error();
        if (losing === "refuse") {
          return HttpResponse.json({ detail: "x" }, { status: 401 });
        }
        const duplicate = punches.has(key);
        if (!duplicate) punches.set(key, punches.size ? "DEPARTED" : "ARRIVED");
        if (losing === "answer") return HttpResponse.error();
        return HttpResponse.json({
          action: punches.get(key),
          attendance: ATTENDANCE,
          duplicate,
          punch: PUNCH,
          site_name: "Main gate",
        });
      })
    );
    return {
      lose: (what: typeof losing) => {
        losing = what;
      },
      punches,
      seen,
    };
  }
  const clickClock = () => fireEvent.click(screen.getByRole("button", BUTTON));

  it("does not count a press twice when only its answer was lost", async () => {
    const api = register();
    api.lose("answer");
    const page = renderClock("scanned-code-123");
    clickClock();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Press again on this page, it will not count twice."
    );
    // Signed out in between: a refusal does not say what became of the first.
    api.lose("refuse");
    clickClock();
    await waitFor(() => expect(api.seen).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getByRole("button", BUTTON)).toBeEnabled()
    );
    // And also after a reload.
    page.unmount();
    renderClock("scanned-code-123");
    api.lose(null);
    clickClock();
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(result).toHaveTextContent("Arrival sent for approval");
    expect(result).toHaveTextContent("Your earlier press had arrived");
    expect([...api.punches.values()]).toEqual(["ARRIVED"]);

    // The next press is a new one: the departure.
    clickClock();
    expect(
      await screen.findByText("Departure sent for approval", { exact: false })
    ).toBeVisible();
    expect(result).not.toHaveTextContent("Your earlier press had arrived");
    expect(api.punches.size).toBe(2);
  });

  it("records the punch when the first press never arrived", async () => {
    const api = register();
    api.lose("request");
    renderClock("scanned-code-123");
    clickClock();
    await screen.findByRole("alert");
    api.lose(null);
    clickClock();
    const result = await screen.findByRole("region", { name: "Clock result" });
    expect(result).not.toHaveTextContent("Your earlier press had arrived");
    expect(api.seen[1]).toBe(api.seen[0]);
    expect(api.punches.size).toBe(1);
  });

  it("uses another key for another clock point", async () => {
    const api = register();
    api.lose("request");
    renderClock();
    const code = screen.getByLabelText("Clock point code");
    fireEvent.change(code, { target: { value: "typed-code-456" } });
    clickClock();
    await screen.findByRole("alert");
    fireEvent.change(code, { target: { value: "typed-code-789" } });
    api.lose(null);
    clickClock();
    await screen.findByRole("region", { name: "Clock result" });
    expect(api.seen[1]).not.toBe(api.seen[0]);
  });

  it("keeps the typed code and says when no answer came back", async () => {
    server.use(http.post(CLOCK_URL, () => HttpResponse.error()));
    renderClock();
    fireEvent.change(screen.getByLabelText("Clock point code"), {
      target: { value: "typed-code-456" },
    });
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not tell if it arrived."
    );
    expect(screen.getByLabelText("Clock point code")).toHaveValue(
      "typed-code-456"
    );
    expect(screen.getByRole("button", BUTTON)).toBeEnabled();
  });
});
