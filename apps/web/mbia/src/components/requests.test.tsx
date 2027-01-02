import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as requestField from "@/components/request-field";
import { RequestForm } from "@/components/request-form";
import { RequestList } from "@/components/request-list";
import { RequestStatus } from "@/components/request-status";

const api = vi.hoisted(() => ({
  loadRequestForms: vi.fn(),
  lookUpRequest: vi.fn(),
  sendRequest: vi.fn(),
}));
vi.mock("@/lib/requests-api", () => api);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_API_URL: "https://api.example.test",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0xSITEKEY",
  },
}));
vi.mock("@barrelsgd/ui/components/ui/turnstile", () => ({
  Turnstile: ({ onToken }: { onToken: (token: string | null) => void }) => (
    <button onClick={() => onToken("tok-1")} type="button">
      Solve check
    </button>
  ),
}));

const FEEDBACK_LINK = /feedback or compliment/iu;
const FILMING_LINK = /filming/iu;
const CLOSED = /not available right now/u;
const TELL_AIRLINE =
  /tell your airline, travel agent or tour organizer which help you need/u;
const EMAIL_PROBLEM = /Enter an email address/u;
const NO_HEALTH = /do not describe a health condition/u;
const REFERENCE = "REQ-2222-2222-2222";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const UNDER_WORK = /We are working on your request/u;
const DIRECTION = "Is the flight arriving or departing?";
const HELP_NOTE = /Anything else about the help/u;
const CLEAR = "Clear the form";

function open(kinds: string[], airports: string[] = []) {
  api.loadRequestForms.mockResolvedValue({
    kinds,
    airports,
    retention_days: 180,
  });
}

function warnsBeforeLeaving() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

async function clearOnReturn(
  slug: string,
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>
) {
  view.unmount();
  render(<RequestForm slug={slug} />);
  await user.click(await screen.findByRole("button", { name: CLEAR }));
}

beforeEach(() => {
  for (const mock of Object.values(api)) {
    mock.mockReset();
  }
});

describe("RequestList", () => {
  it("offers the open forms only", async () => {
    open(["feedback"]);
    render(<RequestList />);
    expect(
      await screen.findByRole("link", { name: FEEDBACK_LINK })
    ).toHaveAttribute("href", "/requests/feedback");
    expect(screen.queryByText("Cold storage")).not.toBeInTheDocument();
  });

  it("points to the contact page when nothing is open", async () => {
    api.loadRequestForms.mockResolvedValue(null);
    render(<RequestList />);
    expect(
      await screen.findByRole("link", { name: "contact us" })
    ).toHaveAttribute("href", "/contact");
  });

  it("asks again after a failure", async () => {
    api.loadRequestForms.mockRejectedValueOnce(new Error("down"));
    const user = userEvent.setup();
    render(<RequestList />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    open(["filming"]);
    await user.click(retry);
    expect(
      await screen.findByRole("link", { name: FILMING_LINK })
    ).toBeInTheDocument();
  });
});

describe("RequestForm", () => {
  it("has nothing to send before the page is ready", () => {
    const html = renderToString(<RequestForm slug="feedback" />);
    expect(html).not.toContain("<form");
    expect(html).toContain("needs JavaScript");
  });

  it("says when a form is closed", async () => {
    open(["feedback"]);
    render(<RequestForm slug="late-opening" />);
    expect(await screen.findByText(CLOSED)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("never sends a passenger who needs assistance to the contact page", async () => {
    const slug = "passenger-assistance";
    expect(renderToString(<RequestForm slug={slug} />)).toMatch(TELL_AIRLINE);
    open(["feedback"]);
    const closed = render(<RequestForm slug={slug} />);
    expect(await screen.findByText(CLOSED)).toHaveTextContent(TELL_AIRLINE);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    closed.unmount();
    api.loadRequestForms.mockRejectedValueOnce(new Error("down"));
    render(<RequestForm slug={slug} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(TELL_AIRLINE);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("keeps a closed footage form away from the shared inbox", async () => {
    open(["noise"]);
    render(<RequestForm slug="camera-footage" />);
    expect(await screen.findByText(CLOSED)).toHaveTextContent(
      "call the airport"
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each(["noise", "footage"])(
    "sends %s and keeps its retention promise",
    async (kind) => {
      open([kind]);
      const footage = kind === "footage";
      api.sendRequest.mockResolvedValue({
        ok: true,
        data: { reference: REFERENCE },
      });
      const user = userEvent.setup();
      const view = render(
        <RequestForm slug={footage ? "camera-footage" : "noise-complaint"} />
      );
      await screen.findByLabelText("Date");
      if (footage) {
        expect(view.container).toHaveTextContent("does not guarantee");
        expect(view.container).toHaveTextContent("90 days after we receive");
        expect(view.container).toHaveTextContent("identity documents");
        expect(view.container.querySelector('input[type="file"]')).toBeNull();
      }
      const details = footage
        ? {
            from_time: "09:45",
            to_time: "10:45",
            reason: "Find a missing case",
            case_reference: "EX-42",
          }
        : { heard_at: "11:00", sound: "A low rumble", frequency: "Twice" };
      const day = new Date(Date.now() - 172_800_000).toISOString().slice(0, 10);
      const fields = { occurred_on: day, place: "Example Square", ...details };
      for (const [name, value] of Object.entries({
        ...fields,
        name: "Jane Example",
        email: "jane@example.test",
      })) {
        const input = view.container.querySelector<HTMLInputElement>(
          `[name="${name}"]`
        );
        if (!input) throw new Error(name);
        await user.type(input, value);
      }
      if (footage)
        await user.selectOptions(
          screen.getByLabelText("Are you in the footage yourself?"),
          "no"
        );
      await user.click(screen.getByRole("button", { name: "Solve check" }));
      await user.click(screen.getByRole("button", { name: "Send request" }));
      expect(await screen.findByText(REFERENCE)).toBeInTheDocument();
      expect(api.sendRequest.mock.calls[0]?.[1]).toMatchObject({
        retention_days: footage ? 90 : 180,
        details: { kind, ...fields, ...(footage ? { in_footage: "no" } : {}) },
      });
    }
  );

  it("sends the answers and shows the reference", async () => {
    open(["feedback"]);
    api.sendRequest.mockResolvedValue({
      ok: true,
      data: { reference: REFERENCE },
    });
    const user = userEvent.setup();
    const view = render(<RequestForm slug="feedback" />);
    await user.selectOptions(
      await screen.findByLabelText("What would you like to send?"),
      "compliment"
    );
    await user.type(
      screen.getByLabelText("Your message"),
      "The staff were very kind."
    );
    await user.type(screen.getByLabelText("Your name"), "Jane Reader");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    await user.click(screen.getByRole("button", { name: "Solve check" }));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(REFERENCE)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "We received your request" })
    ).toHaveFocus();
    expect(api.sendRequest).toHaveBeenCalledWith("https://api.example.test", {
      request_key: expect.stringMatching(UUID),
      retention_days: 180,
      name: "Jane Reader",
      email: "jane@example.test",
      details: {
        kind: "feedback",
        type: "compliment",
        message: "The staff were very kind.",
      },
      turnstile_token: "tok-1",
    });
    expect(warnsBeforeLeaving()).toBe(false);
    view.unmount();
    render(<RequestForm slug="feedback" />);
    expect(await screen.findByLabelText("Your name")).toHaveValue("");
    expect(screen.queryByRole("button", { name: CLEAR })).toBeNull();
  });

  it("restores answers only on their own form and keeps them in memory", async () => {
    open(["assistance", "feedback"]);
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const localEntries = Object.entries(localStorage);
    const sessionEntries = Object.entries(sessionStorage);
    const user = userEvent.setup();
    const slug = "passenger-assistance";
    try {
      const view = render(<RequestForm slug={slug} />);
      await user.click(await screen.findByLabelText("Wheelchair"));
      await user.click(screen.getByLabelText("A person to guide the way"));
      await user.selectOptions(screen.getByLabelText(DIRECTION), "departing");
      await user.type(screen.getByLabelText("Day of travel"), "2027-02-10");
      await user.type(screen.getByLabelText(HELP_NOTE), "Meet at the gate.");
      await user.type(screen.getByLabelText("Your name"), "Robin Vale");
      view.unmount();

      const other = render(<RequestForm slug="feedback" />);
      expect(await screen.findByLabelText("Your name")).toHaveValue("");
      expect(screen.queryByRole("button", { name: CLEAR })).toBeNull();
      other.unmount();

      const returned = render(<RequestForm slug={slug} />);
      expect(await screen.findByLabelText("Wheelchair")).toBeChecked();
      expect(screen.getByLabelText("A person to guide the way")).toBeChecked();
      expect(screen.getByLabelText("Other help")).not.toBeChecked();
      expect(screen.getByLabelText(DIRECTION)).toHaveValue("departing");
      expect(screen.getByLabelText("Day of travel")).toHaveValue("2027-02-10");
      expect(screen.getByLabelText(HELP_NOTE)).toHaveValue("Meet at the gate.");
      expect(screen.getByLabelText("Your name")).toHaveValue("Robin Vale");
      expect(screen.getByText("Your answers were kept.")).toBeVisible();
      const clear = screen.getByRole("button", { name: CLEAR });
      expect(clear).toHaveClass("min-h-11");
      await user.click(clear);
      expect(screen.getByLabelText("Wheelchair")).toHaveFocus();
      expect(screen.getByLabelText("Wheelchair")).not.toBeChecked();
      expect(screen.getByLabelText(DIRECTION)).toHaveValue("");
      expect(screen.getByLabelText("Day of travel")).toHaveValue("");
      expect(screen.getByLabelText(HELP_NOTE)).toHaveValue("");
      expect(screen.getByLabelText("Your name")).toHaveValue("");
      expect(warnsBeforeLeaving()).toBe(false);
      returned.unmount();
      render(<RequestForm slug={slug} />);
      expect(await screen.findByLabelText("Your name")).toHaveValue("");
      expect(screen.queryByRole("button", { name: CLEAR })).toBeNull();
      expect(storage).not.toHaveBeenCalled();
      expect(Object.entries(localStorage)).toEqual(localEntries);
      expect(Object.entries(sessionStorage)).toEqual(sessionEntries);
    } finally {
      storage.mockRestore();
    }
  });

  it("restores the selected radio option", async () => {
    open(["assistance"]);
    const slug = "passenger-assistance";
    const user = userEvent.setup();
    const original = requestField.RequestFieldInput;
    const field = vi
      .spyOn(requestField, "RequestFieldInput")
      .mockImplementation((props) =>
        props.field.name === "direction" ? (
          <>
            <label>
              <input name="direction" type="radio" value="arriving" /> Arriving
            </label>
            <label>
              <input name="direction" type="radio" value="departing" />{" "}
              Departing
            </label>
          </>
        ) : (
          original(props)
        )
      );
    try {
      const view = render(<RequestForm slug={slug} />);
      await user.click(await screen.findByRole("radio", { name: "Departing" }));
      view.unmount();
      render(<RequestForm slug={slug} />);
      expect(
        await screen.findByRole("radio", { name: "Departing" })
      ).toBeChecked();
      expect(screen.getByRole("radio", { name: "Arriving" })).not.toBeChecked();
      await user.click(screen.getByRole("button", { name: CLEAR }));
    } finally {
      field.mockRestore();
    }
  });

  it("warns before leaving while there are unsent answers", async () => {
    open(["feedback"]);
    const user = userEvent.setup();
    const slug = "feedback";
    const view = render(<RequestForm slug={slug} />);
    const name = await screen.findByLabelText("Your name");
    expect(warnsBeforeLeaving()).toBe(false);
    await user.click(screen.getByRole("button", { name: "Solve check" }));
    expect(warnsBeforeLeaving()).toBe(false);
    await user.type(name, "Robin Vale");
    expect(warnsBeforeLeaving()).toBe(true);
    await user.clear(name);
    expect(warnsBeforeLeaving()).toBe(false);
    view.unmount();
    expect(warnsBeforeLeaving()).toBe(false);

    const next = render(<RequestForm slug={slug} />);
    await user.type(await screen.findByLabelText("Your name"), "Robin Vale");
    next.unmount();
    expect(warnsBeforeLeaving()).toBe(true);
    render(<RequestForm slug={slug} />);
    await user.click(await screen.findByRole("button", { name: CLEAR }));
    expect(warnsBeforeLeaving()).toBe(false);
  });

  it("marks each wrong answer, goes to the first and sends nothing", async () => {
    open(["assistance"]);
    const user = userEvent.setup();
    render(<RequestForm slug="passenger-assistance" />);
    await user.click(
      await screen.findByRole("button", { name: "Send request" })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Please correct the marked answers."
    );
    expect(screen.getByLabelText("Wheelchair")).toHaveFocus();
    expect(screen.getByLabelText("Email")).toHaveAccessibleDescription(
      EMAIL_PROBLEM
    );
    expect(screen.getByText(NO_HEALTH)).toBeVisible();
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("takes no changes while it sends", async () => {
    open(["feedback"]);
    let refuse: (result: unknown) => void = () => undefined;
    api.sendRequest.mockReturnValue(
      new Promise((resolve) => {
        refuse = resolve;
      })
    );
    const user = userEvent.setup();
    const view = render(<RequestForm slug="feedback" />);
    await user.selectOptions(
      await screen.findByLabelText("What would you like to send?"),
      "feedback"
    );
    await user.type(screen.getByLabelText("Your message"), "Hard to read.");
    await user.type(screen.getByLabelText("Your name"), "Jane Reader");
    const email = screen.getByLabelText("Email");
    await user.type(email, "jane@example.test");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(email).toBeDisabled();
    await user.type(email, "x");
    refuse({ ok: false, message: "Verification failed." });
    expect(await screen.findByText("Verification failed.")).toBeInTheDocument();
    expect(email).toBeEnabled();
    expect(email).toHaveValue("jane@example.test");
    await clearOnReturn("feedback", view, user);
  });

  it("keeps the answers after a refusal or a lost connection", async () => {
    open(["feedback"]);
    api.sendRequest
      .mockResolvedValueOnce({ ok: false, message: "Verification failed." })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ ok: false, message: "Too slow." });
    const user = userEvent.setup();
    const view = render(<RequestForm slug="feedback" />);
    await user.selectOptions(
      await screen.findByLabelText("What would you like to send?"),
      "feedback"
    );
    const message = screen.getByLabelText("Your message");
    await user.type(message, "The signs are hard to read.");
    await user.type(screen.getByLabelText("Your name"), "Jane Reader");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    const send = screen.getByRole("button", { name: "Send request" });
    await user.click(send);
    expect(await screen.findByText("Verification failed.")).toBeInTheDocument();
    await user.click(send);
    expect(
      await screen.findByText("Could not reach the server. Please try again.")
    ).toBeInTheDocument();
    expect(message).toHaveValue("The signs are hard to read.");
    // The same answers again are the same request; other answers are a new one.
    await user.click(send);
    await user.type(message, "!");
    await user.click(send);
    // Back to the first answers: still the first request.
    await user.type(message, "{Backspace}");
    await user.click(send);
    await waitFor(() => expect(api.sendRequest).toHaveBeenCalledTimes(5));
    const keys = api.sendRequest.mock.calls.map(([, body]) => body.request_key);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(keys[3]).not.toBe(keys[0]);
    expect(keys[4]).toBe(keys[0]);

    await user.click(screen.getByRole("button", { name: "Solve check" }));
    view.unmount();
    api.sendRequest.mockResolvedValue({
      ok: true,
      data: { reference: REFERENCE },
    });
    render(<RequestForm slug="feedback" />);
    await user.click(
      await screen.findByRole("button", { name: "Send request" })
    );
    expect(await screen.findByText(REFERENCE)).toBeVisible();
    expect(api.sendRequest.mock.lastCall?.[1]).toMatchObject({
      request_key: keys[0],
      turnstile_token: undefined,
    });
  });

  it("sends the same answers again after midnight, but no new ones", async () => {
    open(["late_opening"]);
    api.sendRequest.mockResolvedValue({ ok: false, message: "Too slow." });
    vi.useFakeTimers({
      now: new Date("2027-02-10T15:00:00Z"),
      toFake: ["Date"],
    });
    try {
      const user = userEvent.setup();
      const view = render(<RequestForm slug="late-opening" />);
      await user.type(
        await screen.findByLabelText("Airline or operator"),
        "Example Air"
      );
      await user.type(screen.getByLabelText("Flight number"), "XX9");
      await user.selectOptions(
        screen.getByLabelText("Is the flight arriving or departing?"),
        "arriving"
      );
      await user.type(screen.getByLabelText("Day of the flight"), "2027-02-10");
      await user.type(screen.getByLabelText("Expected time"), "23:40");
      const reason = screen.getByLabelText("Reason");
      await user.type(reason, "Late inbound aircraft");
      await user.type(screen.getByLabelText("Your name"), "Jane Reader");
      await user.type(screen.getByLabelText("Email"), "jane@example.test");
      const send = screen.getByRole("button", { name: "Send request" });
      await user.click(send);
      vi.setSystemTime(new Date("2027-02-11T15:00:00Z"));
      await user.click(send);
      expect(api.sendRequest).toHaveBeenCalledTimes(2);
      await user.type(reason, "!");
      await user.click(send);
      expect(api.sendRequest).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Please correct the marked answers."
      );
      await clearOnReturn("late-opening", view, user);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RequestStatus", () => {
  it("cannot be sent before the page is ready", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<RequestStatus />);
    expect(page.querySelector('button[type="submit"]')).toBeDisabled();
    render(<RequestStatus />);
    expect(screen.getByRole("button", { name: "Look up" })).toBeEnabled();
  });

  it("shows the state and its date", async () => {
    api.lookUpRequest.mockResolvedValue({
      ok: true,
      data: { state: "in_progress", state_changed_at: "2027-02-10T15:00:00Z" },
    });
    const user = userEvent.setup();
    render(<RequestStatus />);
    await user.type(screen.getByLabelText("Reference"), REFERENCE);
    await user.type(
      screen.getByLabelText("Email you used"),
      "jane@example.test"
    );
    await user.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "We are working on your request. Since 10 February 2027"
    );
  });

  it("names the decision", async () => {
    api.lookUpRequest.mockResolvedValue({
      ok: true,
      data: {
        state: "done",
        decision: "approved",
        state_changed_at: "2027-02-10T15:00:00Z",
      },
    });
    const user = userEvent.setup();
    render(<RequestStatus />);
    await user.type(screen.getByLabelText("Reference"), REFERENCE);
    await user.type(screen.getByLabelText("Email you used"), "a@example.test");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your request was approved."
    );
  });

  it.each(["Reference", "Email you used"])(
    "takes the old result away when the %s changes",
    async (label) => {
      const result = {
        ok: true,
        data: {
          state: "in_progress",
          decision: null,
          state_changed_at: "2027-02-10T15:00:00Z",
        },
      };
      let reply: (value: typeof result) => void = () => undefined;
      api.lookUpRequest.mockResolvedValueOnce(result).mockReturnValueOnce(
        new Promise((resolve) => {
          reply = resolve;
        })
      );
      const user = userEvent.setup();
      render(<RequestStatus />);
      await user.type(screen.getByLabelText("Reference"), REFERENCE);
      await user.type(
        screen.getByLabelText("Email you used"),
        "a@example.test"
      );
      const button = screen.getByRole("button", { name: "Look up" });
      await user.click(button);
      expect(await screen.findByText(UNDER_WORK)).toBeInTheDocument();
      await user.type(screen.getByLabelText(label), "x");
      expect(screen.queryByText(UNDER_WORK)).not.toBeInTheDocument();
      // A reply that arrives after a change is not shown beside the new answers.
      await user.click(button);
      await user.type(screen.getByLabelText(label), "y");
      reply(result);
      await screen.findByRole("button", { name: "Look up" });
      expect(screen.queryByText(UNDER_WORK)).not.toBeInTheDocument();
    }
  );

  it("asks for both and does not call without them", async () => {
    const user = userEvent.setup();
    render(<RequestStatus />);
    await user.click(screen.getByRole("button", { name: "Look up" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Reference")).toHaveFocus()
    );
    expect(screen.getByText("Enter your reference.")).toBeInTheDocument();
    expect(api.lookUpRequest).not.toHaveBeenCalled();
  });
});
