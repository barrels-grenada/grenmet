import type { RegisterObservationRead } from "@barrelsgd/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { codedReport } from "@/test/coded-report";

const ALL_DECISIONS = {
  data: {
    is_superuser: false,
    permission_keys: [
      "eregister.observations.accept",
      "eregister.observations.reject",
      "eregister.observations.reopen",
      "eregister.observations.review",
    ],
  },
};

const mocks = vi.hoisted(() => ({
  accept: vi.fn(),
  access: vi.fn(),
  list: vi.fn(),
  reject: vi.fn(),
  reopen: vi.fn(),
  review: vi.fn(),
}));

// Stands for the client that names the account of the page (tested in account-changed.test.tsx).
vi.mock("@/lib/page-account-client", () => ({
  useAccountClient: () => "page-client",
}));
vi.mock("@barrelsgd/api-client", () => ({
  eregisterAcceptRegisterObservation: mocks.accept,
  eregisterListRegisterObservations: mocks.list,
  eregisterOverrideRegisterObservationBufr: vi.fn(),
  eregisterRejectRegisterObservation: mocks.reject,
  eregisterReopenRegisterObservation: mocks.reopen,
  eregisterReviewRegisterObservation: mocks.review,
  useAuthGetEffectiveAccess: () => mocks.access(),
}));

import {
  blockedLine,
  decisionError,
  PAGE_SIZE,
  QcBadge,
  QcQueue,
  serverAllows,
} from "./eregister-qc";

const ME = "user-me";
const OTHER = "user-other";
const MINE = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";
const DONE = "33333333-3333-4333-8333-333333333333";

function observation(
  overrides: Partial<RegisterObservationRead>
): RegisterObservationRead {
  return {
    actor_id: OTHER,
    actor_name: "Pat Observer",
    coded: "AAXX 18124 78958 11468 10715=",
    created_at: "2026-10-18T12:01:00",
    id: THEIRS,
    issues: [],
    kind: "SYNOP",
    observed_at: "2026-10-18T12:00:00",
    state: "draft",
    station_id: "78958",
    updated_at: "2026-10-18T12:01:00",
    ...overrides,
  } as RegisterObservationRead;
}

const REASON_LABEL = /Reason \(required\)/u;
const SAM_OBSERVER = /Sam Observer/u;
const NOTE_OR_REASON = /Note \(optional\)|Reason \(required\)/u;
const NOTE_LABEL = /Note \(optional\)/u;
const RECORDED_BY = /Recorded by Pat Observer/u;
const STANDARD_HOURS = /standard hours/u;
const CHANGED_MESSAGE = /saved or decided since you opened it/u;
const OWN_HINT = /another person reviews it/u;
const BLOCKED_NOTE = /not available for this observation/u;

/** Answer each queue by the filter the panel sends. */
function serve(queues: {
  awaiting?: RegisterObservationRead[];
  review?: RegisterObservationRead[];
  total?: number;
}) {
  mocks.list.mockImplementation(
    (options: { query: { state: string; offset?: number } }) => {
      const awaiting = options.query.state === "draft,qc_pending";
      const rows = awaiting ? (queues.awaiting ?? []) : (queues.review ?? []);
      return Promise.resolve({
        data: {
          observations: rows,
          total: awaiting ? rows.length : (queues.total ?? rows.length),
        },
        error: undefined,
      });
    }
  );
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset();
  }
  mocks.access.mockReturnValue(ALL_DECISIONS);
});

describe("QcBadge", () => {
  it("labels each state", () => {
    render(<QcBadge state="accepted" />);
    expect(screen.getByText("Accepted")).toBeTruthy();
  });
});

describe("decisionError", () => {
  it("prefers the server detail, plain or with issues", () => {
    expect(decisionError({ detail: "Cannot accept" }, 409)).toBe(
      "Cannot accept"
    );
    expect(
      decisionError({ detail: { issues: [], message: "dew_point: bad" } }, 422)
    ).toBe("dew_point: bad");
    expect(decisionError(undefined, 403)).toContain("permission");
  });
});

describe("QcQueue", () => {
  it("asks the server for each queue by state, not for the latest rows", async () => {
    serve({});
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    const queries = mocks.list.mock.calls.map((call) => call[0].query);
    expect(queries).toContainEqual(
      expect.objectContaining({
        kind: "SYNOP",
        limit: PAGE_SIZE,
        offset: 0,
        state: "draft,qc_pending",
      })
    );
    expect(queries).toContainEqual(
      expect.objectContaining({ reviewed: false, state: "accepted" })
    );
    expect(
      await screen.findByText("No observations are waiting for acceptance.")
    ).toBeTruthy();
    expect(
      screen.getByText("No accepted observations are waiting for a review.")
    ).toBeTruthy();
  });

  it("shows the coded row, errors, warnings and who recorded each item", async () => {
    serve({
      awaiting: [
        observation({
          issues: [
            {
              code: "non_synoptic_hour",
              field: "time_utc",
              message: "SYNOP is made at the standard hours",
              severity: "warning",
            },
            {
              code: "out_of_range",
              field: "metar_text",
              message: "METAR gust 300 kt is not possible",
              severity: "error",
            },
          ],
        }),
      ],
    });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    const coded = await screen.findByText(
      codedReport("AAXX 18124 78958 11468 10715=")
    );
    expect(coded).toHaveClass("whitespace-pre-wrap");
    expect(coded).not.toHaveClass("overflow-x-auto");
    expect(coded).not.toHaveAttribute("tabindex");
    expect(screen.getByText(RECORDED_BY)).toBeTruthy();
    expect(screen.getByText(STANDARD_HOURS)).toBeTruthy();
    // A refused entry says so before anybody presses Accept.
    expect(
      screen.getByText("Error: METAR gust 300 kt is not possible")
    ).toBeTruthy();
  });

  it("accepts the version of the observer's own draft shown in the queue", async () => {
    const updated = observation({ actor_id: ME, id: MINE, state: "accepted" });
    mocks.accept.mockResolvedValue({ data: updated, error: undefined });
    serve({ awaiting: [observation({ actor_id: ME, id: MINE })] });
    const onDecided = vi.fn();
    render(<QcQueue onDecided={onDecided} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "WIS2 and email require station sending to be on."
    );
    expect(screen.getByText(NOTE_LABEL)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Accept observation" }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith(updated));
    expect(mocks.accept.mock.calls[0]?.[0]).toMatchObject({
      body: { reason: null, updated_at: "2026-10-18T12:01:00" },
      path: { observation_id: MINE },
    });
    // The queues are read again after the decision.
    await waitFor(() =>
      expect(mocks.list.mock.calls.length).toBeGreaterThan(2)
    );
  });

  it("shows each button only to the holder of its key (#3424)", async () => {
    mocks.access.mockReturnValue({
      data: {
        is_superuser: false,
        permission_keys: ["eregister.observations.accept"],
      },
    });
    serve({
      awaiting: [observation({})],
      review: [observation({ id: DONE, state: "accepted" })],
    });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    expect(await screen.findByRole("button", { name: "Accept" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });

  it("shows no decision buttons before access has loaded", async () => {
    mocks.access.mockReturnValue({ data: undefined });
    serve({ awaiting: [observation({})] });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    expect(await screen.findByText(RECORDED_BY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it("offers only what the API's allowed_actions permits (#1181)", async () => {
    // The payloads the list route really sends (tests/test_eregister_transitions.py):
    // a METAR draft cannot be accepted; an accepted SYNOP can be reopened.
    serve({
      awaiting: [observation({ allowed_actions: ["reject"], kind: "METAR" })],
      review: [
        observation({
          allowed_actions: ["reopen", "correct"],
          id: DONE,
          state: "accepted",
        }),
      ],
    });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    const accept = await screen.findByRole("button", { name: "Accept" });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(blockedLine(["Accept"]))).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Reopen" }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
    // Review is not table-decided; it keeps the four-eyes rule.
    expect(
      (screen.getByRole("button", { name: "Review" }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
    expect(screen.getAllByText(BLOCKED_NOTE)).toHaveLength(1);
  });

  it("does not second-guess a row without allowed_actions", () => {
    const row = observation({});
    expect(serverAllows(row, "accept")).toBe(true);
    expect(serverAllows({ ...row, allowed_actions: [] }, "accept")).toBe(false);
    expect(serverAllows({ ...row, allowed_actions: [] }, "review")).toBe(true);
  });

  it("shows each row's IWXXM METAR check in words", async () => {
    serve({
      review: [
        observation({
          id: DONE,
          iwxxm: {
            version: "2025-2",
            valid: false,
            errors: ["missing visibility"],
          },
          state: "accepted",
        } as Partial<RegisterObservationRead>),
      ],
    });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    expect(
      await screen.findByText(
        "IWXXM 2025-2 METAR not valid: missing visibility"
      )
    ).toBeTruthy();
  });

  it("blocks reviewing your own accepted observation and allows others", async () => {
    serve({
      review: [
        observation({ actor_id: ME, id: MINE, state: "accepted" }),
        observation({ id: THEIRS, state: "accepted" }),
      ],
    });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    await screen.findByText(OWN_HINT);
    const review = screen.getAllByRole("button", { name: "Review" });
    expect((review[0] as HTMLButtonElement).disabled).toBe(true);
    expect((review[1] as HTMLButtonElement).disabled).toBe(false);
  });

  it("records a review with an outcome and requires a note for a query", async () => {
    mocks.review.mockResolvedValue({
      data: observation({ review_outcome: "query", state: "accepted" }),
      error: undefined,
    });
    serve({ review: [observation({ state: "accepted" })] });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    const save = screen.getByRole("button", { name: "Save review" });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByLabelText("Query"));
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(REASON_LABEL), {
      target: { value: "Pressure looks high" },
    });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.review).toHaveBeenCalledTimes(1));
    expect(mocks.review.mock.calls[0]?.[0]).toMatchObject({
      body: {
        note: "Pressure looks high",
        outcome: "query",
        updated_at: "2026-10-18T12:01:00",
      },
      path: { observation_id: THEIRS },
    });
  });

  it("reads the record again when it changed since it was opened, so the next try counts", async () => {
    const accepted = observation({ state: "accepted" });
    const changed = {
      ...accepted,
      coded: "AAXX 18124 78958 11468 10720=",
      updated_at: "2026-10-18T12:05:00",
    };
    mocks.review.mockImplementation(({ body }) =>
      Promise.resolve(
        body.updated_at === changed.updated_at
          ? { data: changed, error: undefined }
          : {
              data: undefined,
              error: {
                detail:
                  "The observation was saved or decided since you opened it",
              },
              response: { status: 409 },
            }
      )
    );
    serve({ review: [accepted] });
    const onDecided = vi.fn();
    render(<QcQueue onDecided={onDecided} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    serve({ review: [changed] });
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));
    const refusal = await screen.findByText(CHANGED_MESSAGE);
    expect(refusal.textContent).toContain(
      "2026-10-18 12:00 UTC, nothing was changed"
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDecided).not.toHaveBeenCalled();

    await screen.findByText(codedReport(changed.coded));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.queryByText(CHANGED_MESSAGE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith(changed));
  });

  it("keeps the typed reason of a refused decision for the next try of the same decision", async () => {
    mocks.reject.mockResolvedValue({
      data: undefined,
      error: {
        detail: "The observation was saved or decided since you opened it",
      },
      response: { status: 409 },
    });
    serve({ awaiting: [observation({})] });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.change(screen.getByLabelText(REASON_LABEL), {
      target: { value: "Wrong station" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject observation" }));
    await screen.findByText(CHANGED_MESSAGE);

    const typed = () =>
      (screen.getByLabelText(NOTE_OR_REASON) as HTMLTextAreaElement).value;
    // A reason to reject is no note for an acceptance.
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    expect(typed()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    expect(typed()).toBe("Wrong station");
  });

  it("does not take the typed reason over to another entry of the same hour", async () => {
    mocks.reject.mockImplementation(() => {
      serve({
        awaiting: [
          observation({ actor_name: "Sam Observer", id: "another-entry" }),
        ],
      });
      return Promise.resolve({
        data: undefined,
        error: { detail: "The observation was corrected meanwhile" },
        response: { status: 409 },
      });
    });
    serve({ awaiting: [observation({})] });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.change(screen.getByLabelText(REASON_LABEL), {
      target: { value: "Wrong station" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject observation" }));
    await screen.findByText(SAM_OBSERVER);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(screen.getByLabelText(NOTE_OR_REASON)).toHaveProperty("value", "");
  });

  it("needs a reason before rejecting", async () => {
    mocks.reject.mockResolvedValue({
      data: observation({ state: "rejected" }),
      error: undefined,
    });
    serve({ awaiting: [observation({})] });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    const confirm = screen.getByRole("button", { name: "Reject observation" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(REASON_LABEL), {
      target: { value: "Wrong station" },
    });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.reject).toHaveBeenCalledTimes(1));
    expect(mocks.reject.mock.calls[0]?.[0]).toMatchObject({
      body: { reason: "Wrong station", updated_at: "2026-10-18T12:01:00" },
    });
  });

  it("shows the server's refusal and keeps the dialog open", async () => {
    mocks.accept.mockResolvedValue({
      data: undefined,
      error: {
        detail: {
          issues: [],
          message: "Observation does not pass validation: dew_point",
        },
      },
      response: { status: 422 },
    });
    serve({ awaiting: [observation({})] });
    const onDecided = vi.fn();
    render(<QcQueue onDecided={onDecided} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    fireEvent.click(screen.getByRole("button", { name: "Accept observation" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("dew_point")
    );
    expect(onDecided).not.toHaveBeenCalled();
  });

  it("pages through a long queue from the server", async () => {
    serve({ review: [observation({ state: "accepted" })], total: 25 });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    await screen.findByText("Page 1 of 3");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(
        mocks.list.mock.calls.some((call) => call[0].query.offset === PAGE_SIZE)
      ).toBe(true)
    );
    await screen.findByText("Page 2 of 3");
  });

  it("reopens an accepted observation with a reason", async () => {
    mocks.reopen.mockResolvedValue({
      data: observation({ id: DONE, state: "qc_pending" }),
      error: undefined,
    });
    serve({ review: [observation({ id: DONE, state: "accepted" })] });
    render(<QcQueue onDecided={vi.fn()} userId={ME} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    fireEvent.change(screen.getByLabelText(REASON_LABEL), {
      target: { value: "Observer corrected it" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reopen observation" }));
    await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));
    expect(mocks.reopen.mock.calls[0]?.[0]).toMatchObject({
      body: {
        reason: "Observer corrected it",
        updated_at: "2026-10-18T12:01:00",
      },
    });
  });
});
