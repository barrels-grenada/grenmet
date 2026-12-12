import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubscribeForm } from "@/components/subscribe-form";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_API_URL: "https://api.example.test",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
  },
}));
const submitSubscription = vi.hoisted(() => vi.fn());
vi.mock("@/lib/subscribe-api", () => ({ submitSubscription }));

afterEach(() => {
  vi.unstubAllGlobals();
  submitSubscription.mockReset();
});

describe("SubscribeForm", () => {
  it("requires consent before sending", async () => {
    const user = userEvent.setup();
    render(<SubscribeForm />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please agree to receive the newsletter."
    );
    expect(submitSubscription).not.toHaveBeenCalled();
  });

  it("rejects a malformed email", async () => {
    const user = userEvent.setup();
    render(<SubscribeForm />);
    await user.type(screen.getByLabelText("Email address"), "nope");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please enter a valid email address."
    );
    expect(submitSubscription).not.toHaveBeenCalled();
  });

  it("posts the email and asks the reader to check their inbox", async () => {
    submitSubscription.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<SubscribeForm />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Subscribe" }));

    await waitFor(() => expect(submitSubscription).toHaveBeenCalledOnce());
    expect(submitSubscription).toHaveBeenCalledWith({
      apiUrl: "https://api.example.test",
      email: "a@example.test",
      turnstileToken: undefined,
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Check your email to confirm"
    );
  });

  it("shows the server's message when the request fails", async () => {
    submitSubscription.mockResolvedValue({
      ok: false,
      message: "Too many attempts.",
    });
    const user = userEvent.setup();
    render(<SubscribeForm />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many attempts."
    );
  });
});

const BUTTON_TAG = /<button\b[^>]*>/gu;
const NEEDS_JS = /This form needs JavaScript/u;

describe("SubscribeForm before the page script runs", () => {
  it("keeps submit off and says it needs JavaScript in the server markup", () => {
    const html = renderToString(<SubscribeForm />);
    const submit = (html.match(BUTTON_TAG) ?? []).find((tag) =>
      tag.includes('type="submit"')
    );
    expect(submit).toBeDefined();
    expect(submit).toContain('disabled=""');
    expect(html).toMatch(NEEDS_JS);
  });

  it("enables submit once the page has hydrated", async () => {
    render(<SubscribeForm />);
    const button = screen.getByRole("button", { name: "Subscribe" });
    await waitFor(() => expect(button).toBeEnabled());
  });
});
