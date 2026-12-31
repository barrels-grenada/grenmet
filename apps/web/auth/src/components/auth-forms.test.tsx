// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Route } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInState } from "@/app/actions-types";

const { actionState, formAction, pendingNow } = vi.hoisted(() => ({
  actionState: { current: {} as Record<string, unknown> },
  // One stable spy for the email-code action, so tests can read what was sent.
  formAction: vi.fn(),
  // Set to true while a test simulates a send in flight.
  pendingNow: { current: false },
}));

// Drive each form's rendered state directly; the actions are covered in
// src/test/sign-in-action.test.ts and src/app/code/actions.test.ts.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: (_action: unknown, initial: Record<string, unknown>) => [
      { ...initial, ...actionState.current },
      formAction,
      pendingNow.current,
    ],
  };
});
vi.mock("@/app/actions", () => ({
  forgotPasswordAction: vi.fn(),
  resetPasswordAction: vi.fn(),
  signInAction: vi.fn(),
}));
vi.mock("@/app/code/actions", () => ({ emailCodeAction: vi.fn() }));
// The OTP input reads layout APIs jsdom does not have, so the field is stubbed.
vi.mock("@/components/code-field", () => ({
  CodeField: ({ id, label }: { id: string; label: string }) => (
    <>
      <label htmlFor={id}>{label}</label>
      <input id={id} />
    </>
  ),
}));

import { EmailCodeForm } from "./EmailCodeForm";
import { ForgotPasswordForm } from "./ForgotPasswordForm";
import { ResetPasswordForm } from "./ResetPasswordForm";
import { SignInForm } from "./SignInForm";

function setState(state: Partial<SignInState> | Record<string, unknown>) {
  actionState.current = state;
}

const CODE_HREF = "/?returnTo=%2Fdashboard" as Route;
const BY_SELECTING = /By continuing/u;
const BY_SELECTING_AGREE = /By continuing, you agree to the/u;
const CHANGE_EMAIL = /^Change/u;
const RESEND_BUTTON = /Send a new code/u;

describe("SignInForm (password)", () => {
  beforeEach(() => setState({}));

  it("hides the authenticator code until the account asks for it", () => {
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    // No "create an account" link: it would loop back to the code screen, which
    // "Email me a code instead" already reaches.
    expect(
      screen.queryByRole("link", { name: "Create an account" })
    ).toBeNull();
  });

  it("links to the way back when the account is closed", () => {
    setState({ closed: true, error: "This account is closed." });
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    expect(
      screen.getByRole("link", { name: "Restore your account" })
    ).toHaveAttribute("href", "/restore");
  });

  it("offers Google after the email form, the order of the first screen", () => {
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    const google = screen.getByRole("link", {
      name: "Continue with Google",
    });
    const email = screen.getByLabelText("Email address");
    const controls = Array.from(document.querySelectorAll("a, input"));
    expect(controls.indexOf(email)).toBeLessThan(controls.indexOf(google));
  });

  it("links back to the emailed code under the sign-in button", () => {
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    expect(
      screen.getByRole("link", { name: "Email me a code instead" })
    ).toHaveAttribute("href", CODE_HREF);
  });

  it("hides the emailed-code link during a reauthentication step", () => {
    render(<SignInForm appName={null} codeHref={null} returnTo={null} />);
    expect(
      screen.queryByRole("link", { name: "Email me a code instead" })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("shows only the authenticator step after the MFA prompt", () => {
    setState({ email: "jane@example.com", next: "mfa" });
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    expect(screen.getByLabelText("Authenticator code")).toBeInTheDocument();
    expect(screen.getByText("jane@example.com")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Continue with Google" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Verify and sign in" })
    ).toBeInTheDocument();
  });

  it("shows sign-in errors without asking for email verification", () => {
    setState({ error: "Incorrect email or password", next: null });
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Incorrect email or password"
    );
    expect(
      screen.queryByRole("link", { name: "Verify your email" })
    ).toBeNull();
  });

  it("announces a wrong password and puts focus back in the password field", () => {
    setState({
      email: "jane@example.com",
      error: "Incorrect email or password",
      next: null,
    });
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Incorrect email or password"
    );
    expect(screen.getByLabelText("Password")).toHaveFocus();
  });

  it("does not move focus when there is no error", () => {
    setState({ next: null });
    render(<SignInForm appName={null} codeHref={CODE_HREF} returnTo={null} />);
    expect(screen.getByLabelText("Password")).not.toHaveFocus();
  });
});

describe("what the sign-in forms send about asking who is signing in", () => {
  beforeEach(() => {
    setState({});
    formAction.mockClear();
  });

  async function sent(container: HTMLElement) {
    const form = container.querySelector("form") as HTMLFormElement;
    await act(async () => fireEvent.submit(form));
    expect(formAction).toHaveBeenCalledTimes(1);
    return formAction.mock.calls[0]?.[0] as FormData;
  }

  it.each([
    [true, undefined],
    [true, "mfa"],
    [false, undefined],
  ])("the password form, asking %s, at step %s", async (ask, next) => {
    setState({ email: "ann@example.com", ...(next ? { next } : {}) });
    const { container } = render(
      <SignInForm
        appName={null}
        askWhenSignedIn={ask}
        codeHref={null}
        returnTo={null}
      />
    );
    const data = await sent(container);
    expect(data.get("ask_when_signed_in")).toBe(ask ? "1" : "");
    expect(data.get("email")).toBe("ann@example.com");
  });

  it.each([
    [true, "email"],
    [true, "code"],
    [true, "mfa"],
    [false, "email"],
  ])("the email code form, asking %s, at step %s", async (ask, step) => {
    setState({ email: "ann@example.com", step });
    const { container } = render(
      <EmailCodeForm askWhenSignedIn={ask} returnTo={null} />
    );
    const data = await sent(container);
    expect(data.get("ask_when_signed_in")).toBe(ask ? "1" : "");
    expect(data.get("email")).toBe("ann@example.com");
  });

  it("a request for a new code", () => {
    setState({ email: "ann@example.com", step: "code" });
    render(<EmailCodeForm askWhenSignedIn returnTo={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    const data = formAction.mock.calls[0]?.[0] as FormData;
    expect(data.get("ask_when_signed_in")).toBe("1");
  });
});

describe("ForgotPasswordForm", () => {
  it("says to check your email once the reset link is sent", () => {
    setState({ email: "jane@example.com", error: null, success: true });
    render(<ForgotPasswordForm />);

    expect(screen.getByRole("status")).toHaveTextContent("Check your email");
    expect(screen.getByRole("status")).toHaveTextContent("jane@example.com");
    expect(
      screen.getByRole("link", { name: "Back to sign in" })
    ).toHaveAttribute("href", "/?ask=1");
  });

  it("shows a refusal inline, tied to the email field, with focus on it", () => {
    setState({
      email: "not-sent@example.com",
      error: "Too many reset requests. Try again later.",
      success: false,
    });
    render(<ForgotPasswordForm />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Too many reset requests");
    const email = screen.getByLabelText("Email address");
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAttribute("aria-describedby", alert.id);
    expect(email).toHaveFocus();
  });

  it("shows no error state before anything is submitted", () => {
    setState({});
    render(<ForgotPasswordForm />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Email address")).not.toHaveAttribute(
      "aria-invalid"
    );
  });
});

describe("EmailCodeForm (code first)", () => {
  beforeEach(() => {
    setState({});
    formAction.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks one question first: the email, with the Continue button and the agreement line", () => {
    render(<EmailCodeForm returnTo={null} />);
    expect(screen.getByLabelText("Email address")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Continue" })
    ).toBeInTheDocument();
    // The password route lives on the page, behind "More ways to sign in": the
    // only links here are the Terms and the Privacy Notice above the button.
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href"))
    ).toEqual(["https://barrels.gd/terms", "https://barrels.gd/privacy"]);
  });

  it("puts the agreement line right above the button, with no agreement tick box", () => {
    const { container } = render(<EmailCodeForm returnTo={null} />);
    const button = screen.getByRole("button", {
      name: "Continue",
    });
    expect(button.previousElementSibling).toBe(
      screen.getByText(BY_SELECTING_AGREE)
    );
    // One question here: the newsletter is asked in the account's own set-up.
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("asks nothing about terms on the code step", () => {
    setState({ email: "jane@example.com", step: "code" });
    render(<EmailCodeForm returnTo={null} />);
    expect(screen.queryByText(BY_SELECTING)).toBeNull();
  });

  it("shows the same code step whether or not the address has an account", () => {
    setState({ email: "jane@example.com", step: "code" });
    render(<EmailCodeForm returnTo={null} />);
    const status = screen.getAllByRole("status")[0];
    expect(status).toHaveTextContent(
      "It goes on by itself after the last digit. If nothing arrives, look in spam or junk."
    );
    // The address is shown once, as a chip, with a way back.
    expect(screen.getByTestId("account-chip")).toHaveTextContent(
      "jane@example.com"
    );
    // No wording that depends on the account existing, and one button name.
    expect(document.body.textContent).not.toContain("can sign in");
    expect(document.body.textContent).not.toContain("Create account");
    expect(
      screen.getByRole("button", { name: "Continue" })
    ).toBeInTheDocument();
  });

  it("sends one request when the code submits itself and Continue is tapped at once", () => {
    setState({ email: "jane@example.com", step: "code" });
    const { container, rerender } = render(<EmailCodeForm returnTo={null} />);
    const form = container.querySelector("form") as HTMLFormElement;

    // The sixth digit submits the form; the tap lands before `pending` renders.
    fireEvent.submit(form);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.submit(form);
    expect(formAction).toHaveBeenCalledTimes(1);

    // Once that request has settled (a wrong code, say) the next try goes out.
    pendingNow.current = true;
    rerender(<EmailCodeForm returnTo={null} />);
    pendingNow.current = false;
    rerender(<EmailCodeForm returnTo={null} />);
    fireEvent.submit(form);
    expect(formAction).toHaveBeenCalledTimes(2);
  });

  it("empties the code field after a refused code, ready for the next try", () => {
    setState({ email: "jane@example.com", step: "code" });
    const { container, rerender } = render(<EmailCodeForm returnTo={null} />);
    const field = document.getElementById("code") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "000000" } });
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    pendingNow.current = true;
    rerender(<EmailCodeForm returnTo={null} />);
    pendingNow.current = false;
    setState({ email: "jane@example.com", error: "Wrong", step: "code" });
    rerender(<EmailCodeForm returnTo={null} />);

    const empty = document.getElementById("code") as HTMLInputElement;
    expect(empty).not.toBe(field);
    expect(empty.value).toBe("");
  });

  it("holds 'Send a new code' until the server's cooldown has passed", () => {
    vi.useFakeTimers();
    setState({
      email: "jane@example.com",
      resendAfterSeconds: 60,
      step: "code",
    });
    render(<EmailCodeForm returnTo={null} />);

    const waiting = screen.getByRole("button", {
      name: "Send a new code in 60 seconds",
    });
    expect(waiting).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(
      screen.getByRole("button", { name: "Send a new code in 1 second" })
    ).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(
      screen.getByRole("button", { name: "Send a new code" })
    ).toBeEnabled();
  });

  it("sends the same address again with no code when asked for a new one", () => {
    vi.useFakeTimers();
    setState({
      email: "jane@example.com",
      resendAfterSeconds: 60,
      step: "code",
    });
    render(<EmailCodeForm returnTo="/apps/x" />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));

    expect(formAction).toHaveBeenCalledTimes(1);
    const sent = formAction.mock.calls[0]?.[0] as FormData;
    expect(sent.get("email")).toBe("jane@example.com");
    expect(sent.get("returnTo")).toBe("/apps/x");
    expect(sent.get("code")).toBeNull();
  });

  it("starts again with an empty address when the person changes it", () => {
    setState({ email: "jane@example.com", step: "code" });
    render(<EmailCodeForm returnTo={null} />);
    expect(screen.getByText("Email code")).toBeInTheDocument();

    // A remount reads the action's initial state, as a fresh page would.
    setState({});
    fireEvent.click(screen.getByRole("button", { name: CHANGE_EMAIL }));

    expect(screen.queryByText("Email code")).toBeNull();
    expect(screen.getByLabelText("Email address")).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "Continue" })
    ).toBeInTheDocument();
  });

  it("offers the inbox of the address beside the code, and none it would have to guess", () => {
    setState({ email: "jane@outlook.com", step: "code" });
    const known = render(<EmailCodeForm returnTo={null} />);
    const link = screen.getByRole("link");
    expect(link).toHaveTextContent("Open Outlook");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");
    known.unmount();

    setState({ email: "jane@work.example", step: "code" });
    render(<EmailCodeForm returnTo={null} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  const screenParts = {
    after: <p>Other apps</p>,
    identity: <p>Signing in to Bookings</p>,
    intro: <h1>Sign in or create an account</h1>,
    options: <a href="/google/start">Continue with Google</a>,
    passwordHref: "/?method=password" as Route,
    returnTo: null,
  };

  it("gives the code a page of its own: no other way in but a password", () => {
    setState({ email: "jane@example.com", step: "code" });
    render(<EmailCodeForm {...screenParts} />);

    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent)
    ).toEqual(["Enter your code"]);
    expect(screen.getByText("Signing in to Bookings")).toBeInTheDocument();
    expect(screen.queryByText("Other apps")).toBeNull();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["Use a password instead"]
    );
  });

  it("shows the whole first screen again after 'Change'", () => {
    setState({ email: "jane@example.com", step: "code" });
    render(<EmailCodeForm {...screenParts} />);
    setState({});
    fireEvent.click(screen.getByRole("button", { name: CHANGE_EMAIL }));

    expect(
      screen.getByRole("heading", { name: "Sign in or create an account" })
    ).toBeInTheDocument();
    expect(screen.getByText("Continue with Google")).toBeInTheDocument();
    expect(screen.getByText("Other apps")).toBeInTheDocument();
  });

  it("asks only for the authenticator code when the account needs one", () => {
    setState({ email: "jane@example.com", step: "mfa" });
    const { container } = render(<EmailCodeForm {...screenParts} />);

    expect(
      screen.getByRole("heading", { name: "Enter your authenticator code" })
    ).toBeInTheDocument();
    // The email code is still sent with the form, out of sight.
    expect(container.querySelector("#code")?.closest(".hidden")).not.toBeNull();
    expect(
      container.querySelector("#totp_code")?.closest(".hidden")
    ).toBeNull();
    expect(screen.queryByRole("button", { name: RESEND_BUTTON })).toBeNull();
  });

  it("offers the resend and change-email controls only on the code step", () => {
    render(<EmailCodeForm returnTo={null} />);
    expect(screen.queryByRole("button", { name: RESEND_BUTTON })).toBeNull();
    expect(screen.queryByRole("button", { name: CHANGE_EMAIL })).toBeNull();
  });
});

describe("EmailCodeForm resend and focus", () => {
  const sentState = {
    email: "jane@example.com",
    resendAfterSeconds: 60,
    step: "code",
  };

  beforeEach(() => {
    setState({});
    formAction.mockClear();
    pendingNow.current = false;
  });

  afterEach(() => {
    vi.useRealTimers();
    pendingNow.current = false;
  });

  // Simulates a resend finishing: the action is pending, then settles with a
  // fresh state object carrying the same window.
  function completeResend(rerender: () => void) {
    pendingNow.current = true;
    rerender();
    pendingNow.current = false;
    setState(sentState);
    rerender();
  }

  it("restarts the 60-second countdown on every resend", () => {
    vi.useFakeTimers();
    setState(sentState);
    const { rerender } = render(<EmailCodeForm returnTo={null} />);
    const rerenderForm = () => rerender(<EmailCodeForm returnTo={null} />);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    completeResend(rerenderForm);

    expect(
      screen.getByRole("button", { name: "Send a new code in 60 seconds" })
    ).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(
      screen.getByRole("button", { name: "Send a new code" })
    ).toBeEnabled();

    // A second resend starts a fresh 60 seconds, not the rest of the first.
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    completeResend(rerenderForm);

    expect(
      screen.getByRole("button", { name: "Send a new code in 60 seconds" })
    ).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(
      screen.getByRole("button", { name: "Send a new code in 1 second" })
    ).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(
      screen.getByRole("button", { name: "Send a new code" })
    ).toBeEnabled();
    expect(formAction).toHaveBeenCalledTimes(2);
  });

  it("announces a new code and moves focus to the code field after a resend", () => {
    vi.useFakeTimers();
    setState(sentState);
    const { rerender } = render(<EmailCodeForm returnTo={null} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    completeResend(() => rerender(<EmailCodeForm returnTo={null} />));

    expect(
      screen.getByText("We sent a new email. Check your inbox.")
    ).toBeInTheDocument();
    expect(document.getElementById("code")).toHaveFocus();
  });

  it("keeps the error and the focus when a resend is refused", () => {
    vi.useFakeTimers();
    setState(sentState);
    const { rerender } = render(<EmailCodeForm returnTo={null} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    pendingNow.current = true;
    rerender(<EmailCodeForm returnTo={null} />);
    pendingNow.current = false;
    setState({ ...sentState, error: "Try again in a moment." });
    rerender(<EmailCodeForm returnTo={null} />);

    expect(
      screen.queryByText("We sent a new email. Check your inbox.")
    ).toBeNull();
    expect(document.getElementById("code")).not.toHaveFocus();
  });

  it("moves focus to the email field after 'Change'", () => {
    setState(sentState);
    render(<EmailCodeForm returnTo={null} />);
    setState({});
    fireEvent.click(screen.getByRole("button", { name: CHANGE_EMAIL }));
    expect(screen.getByLabelText("Email address")).toHaveFocus();
  });
});

describe("ResetPasswordForm", () => {
  beforeEach(() => setState({}));

  it("asks for one new password, with a show and hide button, and no second field", () => {
    render(<ResetPasswordForm token="t" />);
    expect(screen.getByLabelText("New password")).toBeInTheDocument();
    expect(screen.queryByLabelText("Confirm new password")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Show password" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Set new password" })
    ).toBeInTheDocument();
  });

  it("goes on to the sign-in form, with the address filled in", () => {
    setState({
      done: {
        email: "jane@example.com",
        passwordReady: true,
        returnTo: "/continue?app=hr",
      },
    });
    render(<ResetPasswordForm token="t" />);
    expect(screen.getByRole("status")).toHaveTextContent("Password changed");
    expect(screen.getByLabelText("Email address")).toHaveValue(
      "jane@example.com"
    );
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(document.querySelector('[name="returnTo"]')).toHaveValue(
      "/continue?app=hr"
    );
  });
});

it("sends an account that cannot use a password yet to the emailed code", () => {
  setState({
    done: { email: "jane@example.com", passwordReady: false, returnTo: null },
  });
  render(<ResetPasswordForm token="t" />);
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/?ask=1"
  );
});

it("offers both ways when the API does not say whether the password works yet", () => {
  setState({ done: { email: "", passwordReady: null, returnTo: null } });
  render(<ResetPasswordForm token="t" />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "If your new password does not work yet, use a code sent to your email."
  );
  expect(screen.getByLabelText("Password")).toHaveValue("");
  expect(
    screen.getByRole("link", { name: "Email me a code instead" })
  ).toHaveAttribute("href", "/?ask=1");
});

describe("password reset requests keep the way back (#3085)", () => {
  beforeEach(() => setState({}));

  it("the forgot-password link from sign-in carries the return address", () => {
    render(
      <SignInForm appName={null} codeHref={null} returnTo="/continue?app=x" />
    );
    expect(
      screen.getByRole("link", { name: "Forgot password?" })
    ).toHaveAttribute(
      "href",
      "/forgot-password?returnTo=%2Fcontinue%3Fapp%3Dx"
    );
  });

  it("the request form sends it on", () => {
    const { container } = render(<ForgotPasswordForm returnTo="/dashboard" />);
    expect(container.querySelector('input[name="returnTo"]')).toHaveValue(
      "/dashboard"
    );
  });
});
