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
const EMAIL_PROBLEM = /Enter an email address/u;
const NO_HEALTH = /do not describe a health condition/u;
const REFERENCE = "REQ-2222-2222-2222";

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
  });

  it("says when a form is closed", async () => {
    open(["feedback"]);
    render(<RequestForm slug="late-opening" />);
    expect(await screen.findByText(CLOSED)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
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

  it("keeps the answers after a refusal or a lost connection", async () => {
    open(["feedback"]);
    api.sendRequest
      .mockResolvedValueOnce({ ok: false, message: "Verification failed." })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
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
    expect(
      await screen.findByText("Could not reach the server. Please try again.")
    ).toBeInTheDocument();
    expect(message).toHaveValue("The signs are hard to read.");
  });
});

describe("RequestStatus", () => {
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

  it("asks for both and does not call without them", async () => {
    const user = userEvent.setup();
    render(<RequestStatus />);
    await user.click(screen.getByRole("button", { name: "Look up" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Reference")).toHaveFocus()
    );
    expect(api.lookUpRequest).not.toHaveBeenCalled();
  });
});
