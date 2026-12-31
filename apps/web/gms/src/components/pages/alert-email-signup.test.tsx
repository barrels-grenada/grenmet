import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertEmailSignup,
  AlertSignupResult,
} from "@/components/pages/alert-email-signup";

const siteKey = vi.hoisted(() => ({ value: "" }));
const widgetResets = vi.hoisted(() => ({ seen: [] as number[] }));

vi.mock("@/lib/env", () => ({
  env: {
    get NEXT_PUBLIC_TURNSTILE_SITE_KEY() {
      return siteKey.value;
    },
  },
}));
vi.mock("@barrelsgd/ui/components/ui/turnstile", () => ({
  Turnstile: ({
    siteKey: key,
    resetKey,
    onToken,
  }: {
    siteKey: string;
    resetKey: number;
    onToken: (token: string | null) => void;
  }) => {
    if (!key) {
      return null;
    }
    widgetResets.seen.push(resetKey);
    return (
      <button
        data-testid="turnstile-widget"
        onClick={() => onToken("tok-test-1")}
        type="button"
      >
        Complete check
      </button>
    );
  },
}));

let search = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  search = "";
  siteKey.value = "";
  widgetResets.seen = [];
});

describe("AlertEmailSignup", () => {
  it("asks for consent before sending", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AlertEmailSignup />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("button", { name: "Email me alerts" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please agree to receive weather alerts by email."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts a valid sign-up and asks the reader to confirm", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AlertEmailSignup />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Email me alerts" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Check your email to confirm"
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/alerts/subscribe",
      expect.objectContaining({
        body: JSON.stringify({ email: "a@example.test" }),
      })
    );
  });

  it("shows the server's message when sign-up fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Too many attempts." }), {
          status: 429,
        })
      )
    );
    const user = userEvent.setup();
    render(<AlertEmailSignup />);
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Email me alerts" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many attempts."
    );
  });
});

describe("AlertEmailSignup with Turnstile", () => {
  it("shows no widget and sends no token when the site key is unset", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AlertEmailSignup />);
    expect(screen.queryByTestId("turnstile-widget")).toBeNull();
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Email me alerts" }));
    await screen.findByRole("status");
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(init.body).toBe('{"email":"a@example.test"}');
  });

  it("shows the widget and sends its token when the site key is set", async () => {
    siteKey.value = "site-key-test-01";
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AlertEmailSignup />);
    await user.click(screen.getByTestId("turnstile-widget"));
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Email me alerts" }));
    await screen.findByRole("status");
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toEqual({
      email: "a@example.test",
      turnstileToken: "tok-test-1",
    });
  });

  it("shows a clear message on a 400 and resets the widget for a retry", async () => {
    siteKey.value = "site-key-test-01";
    const message =
      "We could not verify the security check. Please complete it and try again.";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: message }), { status: 400 })
        )
    );
    const user = userEvent.setup();
    render(<AlertEmailSignup />);
    await user.click(screen.getByTestId("turnstile-widget"));
    await user.type(screen.getByLabelText("Email address"), "a@example.test");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Email me alerts" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(widgetResets.seen).toContain(1);
    expect(
      screen.getByRole("button", { name: "Email me alerts" })
    ).toBeEnabled();
  });
});

const LIST_SPECIFIC_COPY = /alerts?|weather brief|below/iu;

describe("AlertSignupResult", () => {
  it.each([
    ["confirmed", "Your email subscription is confirmed."],
    ["unsubscribed", "You have unsubscribed from this mailing list."],
    ["expired", "This confirmation link has expired."],
    ["invalid", "This link is invalid."],
  ])("announces %s for either GMS mailing list", (result, message) => {
    search = `result=${result}`;
    render(<AlertSignupResult />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(message);
    expect(status).not.toHaveTextContent(LIST_SPECIFIC_COPY);
  });

  it.each(["", "result=bogus", "result=__proto__"])(
    "renders nothing without a known result (%s)",
    (query) => {
      search = query;
      const { container } = render(<AlertSignupResult />);
      expect(container).toBeEmptyDOMElement();
    }
  );
});

const BUTTON_TAG = /<button\b[^>]*>/gu;
const NEEDS_JS = /This form needs JavaScript/u;

describe("AlertEmailSignup before the page script runs", () => {
  it("keeps submit off and says it needs JavaScript in the server markup", () => {
    const html = renderToString(<AlertEmailSignup />);
    const submit = (html.match(BUTTON_TAG) ?? []).find((tag) =>
      tag.includes('type="submit"')
    );
    expect(submit).toBeDefined();
    expect(submit).toContain('disabled=""');
    expect(html).toMatch(NEEDS_JS);
  });

  it("enables submit once the page has hydrated", async () => {
    render(<AlertEmailSignup />);
    const button = screen.getByRole("button", { name: "Email me alerts" });
    await waitFor(() => expect(button).toBeEnabled());
  });
});
