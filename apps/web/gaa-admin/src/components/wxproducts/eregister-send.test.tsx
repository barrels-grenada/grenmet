import type { ObservationSend } from "@barrelsgd/api-client";
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addedInterceptors: [] as ((r: { headers: object }) => { headers: object })[],
  backgroundClient: {
    interceptors: {
      request: {
        use(fn: (r: { headers: object }) => { headers: object }) {
          mocks.addedInterceptors.push(fn);
        },
      },
    },
  },
  email: vi.fn(),
  list: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("@barrelsgd/api-client", () => ({
  createClient: () => mocks.backgroundClient,
  eregisterEmailRegisterObservation: mocks.email,
  eregisterListObservationSends: mocks.list,
  eregisterPublishRegisterObservation: mocks.publish,
}));

import {
  backgroundClient,
  describeSends,
  failedReason,
  useObservationSends,
} from "./eregister-send";
import { ERegisterWorkbook } from "./eregister-workbook";

const EMAIL_BUTTON = /Email observation/u;
const WIS2_BUTTON = /Send last obs/u;
const EMAIL_PROMPT = /Email this observation/u;
const WIS2_PROMPT = /through wis2box/u;
const STATEMENT = "The old system did not send this hour";
const REPEAT_PROMPT = /already sent to this target/u;
const WIS2_ONCE = /WIS2 takes an hour only once/u;
const NO_ANSWER = /No answer came, so this may or may not have been sent/u;
const OBSERVATION = "11111111-1111-4111-8111-111111111111";

function send(overrides: Partial<ObservationSend>): ObservationSend {
  return {
    attempts: 0,
    id: "22222222-2222-4222-8222-222222222222",
    observation_id: OBSERVATION,
    queued_at: "2026-10-18T12:03:10",
    status: "queued",
    target: "email",
    ...overrides,
  };
}

describe("failedReason", () => {
  it("is null when nothing failed", () => {
    expect(failedReason([send({ status: "sent" })])).toBeNull();
  });

  it("reports a failure of a target's latest send", () => {
    expect(
      failedReason([
        send({ last_error: "WIS2 is not configured", status: "failed" }),
      ])
    ).toBe("WIS2 is not configured");
  });

  it("ignores an earlier failure once a later send to the same target went through", () => {
    // Newest first, as the register lists them.
    expect(
      failedReason([
        send({ id: "a", status: "sent" }),
        send({ id: "b", last_error: "old failure", status: "failed" }),
      ])
    ).toBeNull();
  });

  it("reports the latest failure of a target even when an older send to the other target went through", () => {
    expect(
      failedReason([
        send({
          last_error: "WIS2 is not configured",
          status: "failed",
          target: "wis2",
        }),
        send({ status: "sent", target: "email" }),
      ])
    ).toBe("WIS2 is not configured");
  });
});

describe("describeSends", () => {
  it("is empty before anything is sent", () => {
    expect(describeSends([])).toBe("");
  });

  it("summarises an email and a WIS2 hand-off in UTC", () => {
    expect(
      describeSends([
        send({ target: "wis2" }),
        send({
          recipients: 3,
          sent_at: "2026-10-18T12:03:40",
          status: "sent",
        }),
      ])
    ).toBe("Emailed 12:03Z to 3 · Queued for WIS2 12:03Z");
  });

  it("reports failures and queued mail", () => {
    expect(
      describeSends([
        send({ recipients: 2 }),
        send({ status: "failed", target: "wis2" }),
      ])
    ).toBe("Email queued 12:03Z to 2 · WIS2 failed 12:03Z");
  });
});

function Harness({
  approvedId,
  observedAt = "2026-10-18T12:00",
}: {
  approvedId: () => string | null;
  observedAt?: string;
}) {
  const controller = useObservationSends(approvedId, observedAt);
  return (
    <ERegisterWorkbook
      issues={[]}
      metarPreview="TGPY"
      observedAt={observedAt}
      onBack={vi.fn()}
      onSubmit={vi.fn()}
      onValidate={vi.fn()}
      onValidationIssuesChange={vi.fn()}
      onValidationStateChange={vi.fn()}
      onValueChange={vi.fn()}
      saveStatus="idle"
      send={controller}
      station={{
        icao: "TGPY",
        name: "Maurice Bishop International Airport",
        number: "78958",
        observer: "Observer",
        position: "12.0°N · 61.47°W",
      }}
      validationStatus="valid"
      values={{ report_type: "AAXX" }}
    />
  );
}

const ok = (overrides: Partial<ObservationSend>) => ({
  data: send(overrides),
  error: undefined,
});

const emailButton = () => screen.getByRole("button", { name: EMAIL_BUTTON });
const confirmButton = () => screen.getByRole("button", { name: "Confirm" });

beforeEach(() => {
  for (const mock of [mocks.email, mocks.list, mocks.publish]) {
    mock.mockReset();
  }
  mocks.list.mockResolvedValue({ data: { sends: [] }, error: undefined });
});

describe("send actions", () => {
  it("asks before emailing and can be cancelled", () => {
    const approvedId = vi.fn();
    render(<Harness approvedId={approvedId} />);
    fireEvent.click(emailButton());
    expect(screen.getByText(EMAIL_PROMPT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(EMAIL_PROMPT)).toBeNull();
    expect(approvedId).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("emails, shows pending and then the history line", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mocks.email.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const approvedId = () => OBSERVATION;
    render(<Harness approvedId={approvedId} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());

    await waitFor(() => expect(screen.getByText("Sending…")).toBeTruthy());
    await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(1));
    expect(mocks.email.mock.calls[0]?.[0]).toMatchObject({
      body: { old_system_did_not_send: false, resend: false },
      path: { observation_id: OBSERVATION },
    });

    const sent = send({
      recipients: 3,
      sent_at: "2026-10-18T12:03:30",
      status: "sent",
    });
    mocks.list.mockResolvedValue({ data: { sends: [sent] }, error: undefined });
    resolve(ok({ recipients: 3, status: "queued" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Emailed 12:03Z to 3")
    );
    expect(screen.queryByText("Sending…")).toBeNull();
  });

  it("queues for WIS2", async () => {
    mocks.publish.mockResolvedValue(ok({ target: "wis2" }));
    mocks.list.mockResolvedValue({
      data: { sends: [send({ target: "wis2" })] },
      error: undefined,
    });
    render(<Harness approvedId={() => OBSERVATION} />);
    fireEvent.click(screen.getByRole("button", { name: WIS2_BUTTON }));
    expect(screen.getByText(WIS2_PROMPT)).toBeTruthy();
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Queued for WIS2 12:03Z"
      )
    );
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("shows the server's reason when sending is refused", async () => {
    mocks.email.mockResolvedValue({
      data: undefined,
      error: { detail: "No recipients configured" },
    });
    render(<Harness approvedId={() => OBSERVATION} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "No recipients configured"
      )
    );
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("asks again before resending and then sends with resend", async () => {
    mocks.email
      .mockResolvedValueOnce({
        data: undefined,
        error: {
          detail:
            "This observation was already emailed. Send again with resend=true.",
        },
      })
      .mockResolvedValueOnce(ok({ recipients: 2 }));
    render(<Harness approvedId={() => OBSERVATION} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByText(REPEAT_PROMPT)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(2));
    expect(mocks.email.mock.calls[1]?.[0]).toMatchObject({
      body: { resend: true },
    });
  });

  // The API queues no WIS2 file twice (ADR-0032), so a question would have no yes.
  it("says that WIS2 takes an hour once instead of asking to send it again", async () => {
    mocks.publish.mockResolvedValue({
      data: undefined,
      error: {
        detail:
          "This observation was already queued for WIS2. Send again with resend=true.",
      },
      response: { status: 409 },
    });
    mocks.list.mockResolvedValue({
      data: { sends: [send({ target: "wis2" })] },
    });
    render(<Harness approvedId={() => OBSERVATION} />);
    fireEvent.click(screen.getByRole("button", { name: WIS2_BUTTON }));
    fireEvent.click(confirmButton());
    expect(await screen.findByText(WIS2_ONCE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    expect(await screen.findByText("Queued for WIS2 12:03Z")).toBeTruthy();
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("shows a send that went out when its list cannot be read", async () => {
    mocks.email.mockResolvedValue(ok({ recipients: 2 }));
    mocks.list.mockRejectedValue(new TypeError("x"));
    render(<Harness approvedId={() => OBSERVATION} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    expect(await screen.findByText("Email queued 12:03Z to 2")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends nothing without signal, and keeps the question for a new press", async () => {
    mocks.email.mockResolvedValue(ok({ recipients: 2 }));
    render(<Harness approvedId={() => OBSERVATION} />);
    fireEvent.click(emailButton());
    const signal = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    onlineManager.setOnline(false);
    try {
      fireEvent.click(confirmButton());
      expect(await screen.findByText(NOT_SENT)).toBeTruthy();
    } finally {
      signal.mockRestore();
      onlineManager.setOnline(true);
    }
    expect(mocks.email).not.toHaveBeenCalled();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(NOT_SENT)).toBeNull());
  });

  describe("a send that got no clear answer", () => {
    const LOST: [string, () => void][] = [
      ["was cut off", () => mocks.email.mockRejectedValue(new TypeError("x"))],
      [
        "ended in a server error",
        () =>
          mocks.email.mockResolvedValue({
            data: undefined,
            error: { detail: "Service unavailable" },
            response: { status: 503 },
          }),
      ],
    ];

    it.each(LOST)("that %s is not called unsent", async (_name, lose) => {
      lose();
      render(<Harness approvedId={() => OBSERVATION} />);
      fireEvent.click(emailButton());
      fireEvent.click(confirmButton());
      expect(await screen.findByText(NO_ANSWER)).toBeTruthy();
      expect(document.body.textContent).not.toContain("could not be sent");
      expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    });

    it.each(LOST)(
      "that %s shows the send when the register holds it",
      async (_name, lose) => {
        lose();
        mocks.list.mockResolvedValue({ data: { sends: [send({})] } });
        render(<Harness approvedId={() => OBSERVATION} />);
        fireEvent.click(emailButton());
        fireEvent.click(confirmButton());
        expect(
          await screen.findByText("Email queued 12:03Z to 0")
        ).toBeTruthy();
        expect(screen.queryByText(NO_ANSWER)).toBeNull();
        expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
      }
    );

    it("does not take the earlier email for the repeat that got lost", async () => {
      mocks.email
        .mockResolvedValueOnce({
          data: undefined,
          error: {
            detail:
              "This observation was already emailed. Send again with resend=true.",
          },
          response: { status: 409 },
        })
        .mockRejectedValueOnce(new TypeError("x"));
      const sent = send({ sent_at: "2026-10-18T12:03:30", status: "sent" });
      mocks.list.mockResolvedValue({ data: { sends: [sent] } });
      render(<Harness approvedId={() => OBSERVATION} />);
      fireEvent.click(emailButton());
      fireEvent.click(confirmButton());
      const again = await screen.findByRole("button", { name: "Send again" });
      expect(screen.getByText("Emailed 12:03Z to 0")).toBeTruthy();
      await waitFor(() =>
        expect((again as HTMLButtonElement).disabled).toBe(false)
      );
      fireEvent.click(again);
      expect(await screen.findByText(NO_ANSWER)).toBeTruthy();
    });
  });

  describe("an hour from before sending was switched on", () => {
    const refused = {
      data: undefined,
      error: {
        detail: "Not sent: this hour is from before sending was switched on.",
        before_sending_on: true,
      },
    };
    const approved = () => OBSERVATION;
    const statement = () => screen.getByRole("checkbox", { name: STATEMENT });

    async function openStatement(observedAt = "2027-01-04T00:00") {
      const view = render(
        <Harness approvedId={approved} observedAt={observedAt} />
      );
      fireEvent.click(screen.getByRole("button", { name: WIS2_BUTTON }));
      fireEvent.click(confirmButton());
      await waitFor(() => expect(statement()).toBeTruthy());
      return view;
    }

    it("goes only after the person states that the old system did not send it", async () => {
      mocks.publish
        .mockResolvedValueOnce(refused)
        .mockResolvedValueOnce(ok({ target: "wis2" }));
      await openStatement();
      expect(screen.getByTestId("statement-hour").textContent).toBe(
        "Station 78958: Monday 4 January 2027, 00:00 UTC (Sunday 3 January 2027, 20:00 in Grenada)"
      );
      expect(screen.getByRole("alert").textContent).toContain(
        "the old system may have reported it"
      );
      expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
      expect(mocks.publish.mock.calls[0]?.[0]).toMatchObject({
        body: { old_system_did_not_send: false },
      });

      fireEvent.click(statement());
      await waitFor(() =>
        expect((confirmButton() as HTMLButtonElement).disabled).toBe(false)
      );
      fireEvent.click(confirmButton());
      await waitFor(() => expect(mocks.publish).toHaveBeenCalledTimes(2));
      expect(mocks.publish.mock.calls[1]?.[0]).toMatchObject({
        body: { old_system_did_not_send: true, resend: false },
      });
      await waitFor(() => expect(screen.queryByText(WIS2_PROMPT)).toBeNull());
    });

    it("forgets the tick when the hour on the form changes", async () => {
      mocks.publish
        .mockResolvedValueOnce(refused)
        .mockResolvedValueOnce(ok({ target: "wis2" }));
      const view = await openStatement();
      fireEvent.click(statement());
      view.rerender(
        <Harness approvedId={approved} observedAt="2027-01-04T01:00" />
      );
      expect(screen.queryByRole("checkbox", { name: STATEMENT })).toBeNull();
      fireEvent.click(confirmButton());
      await waitFor(() => expect(mocks.publish).toHaveBeenCalledTimes(2));
      expect(mocks.publish.mock.calls[1]?.[0]).toMatchObject({
        body: { old_system_did_not_send: false },
      });
    });

    it("forgets the tick after Cancel", async () => {
      mocks.publish.mockResolvedValue(refused);
      await openStatement();
      fireEvent.click(statement());
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(screen.getByRole("button", { name: WIS2_BUTTON }));
      expect(screen.queryByRole("checkbox", { name: STATEMENT })).toBeNull();
    });
  });

  it("does not send values that are no longer approved", async () => {
    render(<Harness approvedId={() => null} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "not approved for this hour"
      )
    );
    expect(mocks.email).not.toHaveBeenCalled();
  });
});

describe("send history polling", () => {
  it("gives the background client an interceptor that adds the header", () => {
    expect(mocks.addedInterceptors).toHaveLength(1);
    const [add] = mocks.addedInterceptors;
    expect(add?.({ headers: { a: "b" } }).headers).toEqual({
      a: "b",
      "x-background-request": "1",
    });
  });

  it("does not show an older answer over a newer one", async () => {
    const answers: ((value: object) => void)[] = [];
    mocks.list.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    );
    const { result } = renderHook(() =>
      useObservationSends(() => OBSERVATION, "2026-11-08T12:00")
    );
    await act(async () => {
      result.current.track(OBSERVATION).catch(() => undefined);
      result.current.track(OBSERVATION).catch(() => undefined);
      await Promise.resolve();
    });
    await act(async () =>
      answers[1]?.({ data: { sends: [send({ status: "sent" })] } })
    );
    await act(async () =>
      answers[0]?.({ data: { sends: [send({ status: "queued" })] } })
    );
    expect(result.current.history.map(({ status }) => status)).toEqual([
      "sent",
    ]);
  });

  it("marks its own timer polls as background and nothing else", async () => {
    vi.useFakeTimers();
    try {
      mocks.list.mockResolvedValue({
        data: { sends: [send({ status: "queued" })] },
        error: undefined,
      });
      const { result } = renderHook(() =>
        useObservationSends(() => OBSERVATION, "2026-10-18T12:00")
      );
      await act(async () => {
        await result.current.track(OBSERVATION);
      });
      expect(mocks.list.mock.calls[0]?.[0].client).toBeUndefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(mocks.list).toHaveBeenCalledTimes(2);
      expect(mocks.list.mock.calls[1]?.[0].client).toBe(backgroundClient);
    } finally {
      vi.useRealTimers();
    }
  });
});
