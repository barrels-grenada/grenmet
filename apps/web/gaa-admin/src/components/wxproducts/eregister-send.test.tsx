import type { ObservationSend } from "@barrelsgd/api-client";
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

// Stands for the client that names the account of the page (tested in account-changed.test.tsx).
vi.mock("@/lib/page-account-client", () => ({
  useAccountClient: () => "page-client",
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
const REPEAT_PROMPT = /already sent to this target/u;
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
  it("shows partial email delivery in the history and approval summary", () => {
    const summary = "Email reached 1 of 3 recipients (1 stopped, 1 failed)";
    const history = [
      send({ target: "email", status: "failed", last_error: summary }),
    ];
    expect(describeSends(history)).toBe(summary);
    expect(failedReason(history)).toBeNull();
  });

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
  ensureSaved,
}: {
  ensureSaved: () => Promise<string | null>;
}) {
  const controller = useObservationSends(ensureSaved);
  return (
    <ERegisterWorkbook
      issues={[]}
      metarPreview="TGPY"
      observedAt="2026-10-18T12:00"
      onBack={vi.fn()}
      onCloseQuestions={vi.fn()}
      onOpenSign={vi.fn()}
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
    const ensureSaved = vi.fn();
    render(<Harness ensureSaved={ensureSaved} />);
    fireEvent.click(emailButton());
    expect(screen.getByText(EMAIL_PROMPT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(EMAIL_PROMPT)).toBeNull();
    expect(ensureSaved).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("saves, emails, shows pending and then the history line", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mocks.email.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const ensureSaved = vi.fn().mockResolvedValue(OBSERVATION);
    render(<Harness ensureSaved={ensureSaved} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());

    await waitFor(() => expect(screen.getByText("Sending…")).toBeTruthy());
    await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(1));
    expect(mocks.email.mock.calls[0]?.[0]).toMatchObject({
      body: { resend: false },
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
    render(<Harness ensureSaved={vi.fn().mockResolvedValue(OBSERVATION)} />);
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
    render(<Harness ensureSaved={vi.fn().mockResolvedValue(OBSERVATION)} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "No recipients configured"
      )
    );
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("says that the observation is saved when only the send is refused for another person", async () => {
    mocks.email.mockResolvedValue({
      data: undefined,
      error: { code: "account_changed", detail: "Not done" },
      response: { status: 412 },
    });
    render(<Harness ensureSaved={vi.fn().mockResolvedValue(OBSERVATION)} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Not sent: another person is signed in now. The observation was saved. Sign in again in a new tab, then press again."
    );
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
    render(<Harness ensureSaved={vi.fn().mockResolvedValue(OBSERVATION)} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByText(REPEAT_PROMPT)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(2));
    expect(mocks.email.mock.calls[1]?.[0]).toMatchObject({
      body: { resend: true },
    });
  });

  it("does not send when the workbook cannot be saved", async () => {
    render(<Harness ensureSaved={vi.fn().mockResolvedValue(null)} />);
    fireEvent.click(emailButton());
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Fix the errors")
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
      useObservationSends(() => Promise.resolve(OBSERVATION))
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
        useObservationSends(() => Promise.resolve(OBSERVATION))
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
