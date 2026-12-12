import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactForm } from "@/components/contact-form";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_API_URL: "https://api.example.test",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0xSITEKEY",
  },
}));
const submitContact = vi.hoisted(() => vi.fn());
vi.mock("@/lib/contact-api", () => ({ submitContact }));
vi.mock("@barrelsgd/ui/components/ui/turnstile", () => ({
  Turnstile: ({
    onToken,
    siteKey,
  }: {
    onToken: (token: string | null) => void;
    siteKey?: string;
  }) =>
    siteKey ? (
      <button onClick={() => onToken("tok-1")} type="button">
        Solve check
      </button>
    ) : null,
}));

afterEach(() => {
  submitContact.mockReset();
});

describe("ContactForm Turnstile", () => {
  it("shows the widget when a site key is configured and sends its token", async () => {
    submitContact.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<ContactForm />);
    await user.type(screen.getByLabelText("Name"), "Jane Reader");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    await user.type(
      screen.getByLabelText("Message"),
      "I would like to ask about parking."
    );
    await user.click(screen.getByRole("button", { name: "Solve check" }));
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(submitContact).toHaveBeenCalledOnce());
    expect(submitContact).toHaveBeenCalledWith({
      apiUrl: "https://api.example.test",
      input: expect.objectContaining({ turnstileToken: "tok-1" }),
    });
  });

  it("explains a validation problem without sending the form", async () => {
    const user = userEvent.setup();
    render(<ContactForm />);
    await user.type(screen.getByLabelText("Name"), "J");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    await user.type(
      screen.getByLabelText("Message"),
      "I would like to ask about parking."
    );
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Name: please enter at least 2 characters."
    );
    expect(submitContact).not.toHaveBeenCalled();
  });

  it("shows the refusal message and keeps what the visitor typed", async () => {
    submitContact.mockResolvedValue({
      ok: false,
      message: "Verification failed. Please try again.",
    });
    const user = userEvent.setup();
    render(<ContactForm />);
    await user.type(screen.getByLabelText("Name"), "Jane Reader");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    await user.type(
      screen.getByLabelText("Message"),
      "I would like to ask about parking."
    );
    await user.click(screen.getByRole("button", { name: "Solve check" }));
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Verification failed. Please try again."
    );
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Reader");
  });

  it("confirms receipt and clears the form after a successful send", async () => {
    submitContact.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<ContactForm />);
    await user.type(screen.getByLabelText("Name"), "Jane Reader");
    await user.type(screen.getByLabelText("Email"), "jane@example.test");
    await user.type(
      screen.getByLabelText("Message"),
      "I would like to ask about parking."
    );
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Thank you — your message has been received."
    );
    expect(screen.getByLabelText("Name")).toHaveValue("");
  });
});
