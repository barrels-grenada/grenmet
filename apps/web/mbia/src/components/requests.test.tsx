import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

function open(kinds: string[], airports: string[] = []) {
  api.loadRequestForms.mockResolvedValue({
    kinds,
    airports,
    retention_days: 180,
  });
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
    expect(html).toContain(
      "use the phone numbers or email address on our contact page"
    );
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

  it("sends the answers and shows the reference", async () => {
    open(["feedback"]);
    api.sendRequest.mockResolvedValue({
      ok: true,
      data: { reference: REFERENCE },
    });
    const user = userEvent.setup();
    render(<RequestForm slug="feedback" />);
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
      airport_corrected: false,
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

  it.each([
    ["newly required", []],
    ["replaced", ["North"]],
    [
      "restored before the refresh",
      ["North", "MBIA", "Herbert A. Blaize Airport"],
    ],
  ])(
    "refreshes %s airports and keeps the answers on the form",
    async (_, previous) => {
      open(["feedback"], previous);
      api.sendRequest.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      api.sendRequest.mockResolvedValueOnce({
        ok: false,
        message: "Please check your answers and try again.",
        checkAirports: true,
      });
      api.sendRequest.mockResolvedValueOnce({
        ok: true,
        data: { reference: REFERENCE },
      });
      const user = userEvent.setup();
      render(<RequestForm slug="feedback" />);
      const type = await screen.findByLabelText("What would you like to send?");
      await user.selectOptions(type, "compliment");
      await user.type(screen.getByLabelText("Your message"), "Thank you.");
      await user.type(screen.getByLabelText("Your name"), "Jane Reader");
      await user.type(screen.getByLabelText("Email"), "jane@example.test");
      await user.type(
        screen.getByLabelText("Phone (optional)"),
        "473 555 0100"
      );
      if (previous.length > 0) {
        await user.selectOptions(screen.getByLabelText("Airport"), "North");
      } else {
        expect(screen.queryByLabelText("Airport")).not.toBeInTheDocument();
      }
      const restored = previous.length > 1;
      open(
        ["feedback"],
        restored ? previous : ["MBIA", "Herbert A. Blaize Airport"]
      );
      await user.click(screen.getByRole("button", { name: "Send request" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "could not confirm"
      );
      expect(type).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Send request" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        restored ? "Please check your answers" : "The airport choices changed"
      );
      const airport = screen.getByLabelText("Airport");
      expect(airport).toHaveValue(restored ? "North" : "");
      expect(type).toHaveValue("compliment");
      expect(screen.getByLabelText("Your message")).toHaveValue("Thank you.");
      expect(screen.getByLabelText("Your name")).toHaveValue("Jane Reader");
      expect(screen.getByLabelText("Email")).toHaveValue("jane@example.test");
      expect(screen.getByLabelText("Phone (optional)")).toHaveValue(
        "473 555 0100"
      );
      await user.selectOptions(airport, "MBIA");
      await user.click(screen.getByRole("button", { name: "Send request" }));
      expect(await screen.findByText(REFERENCE)).toBeInTheDocument();
      expect(api.sendRequest).toHaveBeenLastCalledWith(
        "https://api.example.test",
        expect.objectContaining({
          airport: "MBIA",
          airport_corrected: true,
          request_key: api.sendRequest.mock.calls[0]?.[1].request_key,
        })
      );
      expect(api.sendRequest.mock.calls[1]?.[1]).toEqual(
        api.sendRequest.mock.calls[0]?.[1]
      );
    }
  );

  it("takes no changes while it sends", async () => {
    open(["feedback"]);
    let refuse: (result: unknown) => void = () => undefined;
    api.sendRequest.mockReturnValue(
      new Promise((resolve) => {
        refuse = resolve;
      })
    );
    const user = userEvent.setup();
    render(<RequestForm slug="feedback" />);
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
  });

  it("keeps the answers after a refusal or a lost connection", async () => {
    open(["feedback"]);
    api.sendRequest
      .mockResolvedValueOnce({ ok: false, message: "Verification failed." })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ ok: false, message: "Verification failed." })
      .mockResolvedValueOnce({ ok: true, data: { reference: REFERENCE } });
    const user = userEvent.setup();
    render(<RequestForm slug="feedback" />);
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
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not confirm"
    );
    expect(message).toHaveValue("The signs are hard to read.");
    await user.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Verification failed."
    );
    await user.type(message, "!");
    expect(message).toHaveValue("The signs are hard to read.");
    await user.click(send);
    expect(await screen.findByText(REFERENCE)).toBeInTheDocument();
    expect(api.sendRequest).toHaveBeenCalledTimes(4);
    const keys = api.sendRequest.mock.calls.map(([, body]) => body.request_key);
    expect(new Set(keys).size).toBe(1);
  });

  it("unlocks the retained answers after a retry fails body validation", async () => {
    open(["feedback"]);
    api.sendRequest
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        ok: false,
        message: "Please check your answers and try again.",
        invalidBody: true,
      })
      .mockResolvedValueOnce({ ok: true, data: { reference: REFERENCE } });
    const user = userEvent.setup();
    render(<RequestForm slug="feedback" />);
    await user.selectOptions(
      await screen.findByLabelText("What would you like to send?"),
      "feedback"
    );
    const message = screen.getByLabelText("Your message");
    const invisible = "Brief\u200b\u200b\u200b\u200b\u200b";
    await user.type(message, invisible);
    await user.type(screen.getByLabelText("Your name"), "Jane Reader");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    const send = screen.getByRole("button", { name: "Send request" });
    await user.click(send);
    expect(message).toBeDisabled();
    await user.click(send);
    expect(message).toBeEnabled();
    expect(message).toHaveValue(invisible);
    await user.clear(message);
    await user.type(message, "The signs are hard to read.");
    await user.click(send);
    expect(await screen.findByText(REFERENCE)).toBeVisible();
    const keys = api.sendRequest.mock.calls.map(([, body]) => body.request_key);
    expect(new Set(keys).size).toBe(1);
  });

  it.each([true, false])(
    "checks dates again after midnight when the API refuses the date (%s)",
    async (refuseDate) => {
      open(["late_opening"]);
      api.sendRequest
        .mockResolvedValueOnce({
          ok: false,
          message: "Too slow.",
          unconfirmed: true,
        })
        .mockResolvedValueOnce(
          refuseDate
            ? {
                ok: false,
                message: "Please check your answers and try again.",
                dateField: "flight_date",
              }
            : { ok: true, data: { reference: REFERENCE } }
        );
      vi.useFakeTimers({
        now: new Date("2027-02-10T15:00:00Z"),
        toFake: ["Date"],
      });
      try {
        const user = userEvent.setup();
        render(<RequestForm slug="late-opening" />);
        await user.type(
          await screen.findByLabelText("Airline or operator"),
          "Example Air"
        );
        await user.type(screen.getByLabelText("Flight number"), "XX9");
        await user.selectOptions(
          screen.getByLabelText("Is the flight arriving or departing?"),
          "arriving"
        );
        const date = screen.getByLabelText("Day of the flight");
        await user.type(date, "2027-02-10");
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
        if (refuseDate) {
          expect(date).toHaveAttribute("aria-invalid", "true");
          expect(reason).toHaveValue("Late inbound aircraft");
          await user.click(send);
          expect(api.sendRequest).toHaveBeenCalledTimes(2);
          expect(screen.getAllByRole("alert").at(-1)).toHaveTextContent(
            "Please correct the marked answers."
          );
          expect(api.loadRequestForms).toHaveBeenCalledTimes(1);
        } else {
          expect(await screen.findByText(REFERENCE)).toBeVisible();
        }
      } finally {
        vi.useRealTimers();
      }
    }
  );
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
