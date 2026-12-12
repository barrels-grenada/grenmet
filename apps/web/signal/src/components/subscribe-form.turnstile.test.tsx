import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubscribeForm } from "@/components/subscribe-form";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_API_URL: "https://api.example.test",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0xSITEKEY",
  },
}));
const submitSubscription = vi.hoisted(() => vi.fn());
vi.mock("@/lib/subscribe-api", () => ({ submitSubscription }));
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
  submitSubscription.mockReset();
});

describe("SubscribeForm Turnstile", () => {
  it("shows the widget when a site key is configured and sends its token", async () => {
    submitSubscription.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<SubscribeForm />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Solve check" }));
    await user.click(screen.getByRole("button", { name: "Subscribe" }));
    await waitFor(() => expect(submitSubscription).toHaveBeenCalledOnce());
    expect(submitSubscription).toHaveBeenCalledWith({
      apiUrl: "https://api.example.test",
      email: "a@example.test",
      turnstileToken: "tok-1",
    });
  });
});
