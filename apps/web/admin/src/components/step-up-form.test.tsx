// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STEP_UP_CODE_PATTERN } from "@/lib/step-up";
import { StepUpForm } from "./step-up-form";

const action = vi.hoisted(() => ({
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));

vi.mock("@/app/(console)/step-up-actions", () => action);

const HEADING = "Confirm it's you";
const PASSKEY = /passkey/u;
const OPENED = { stepUp: true };

function codeInput(): HTMLInputElement {
  return screen.getByLabelText("Authenticator code");
}

function submit(value: string) {
  fireEvent.change(codeInput(), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("StepUpForm", () => {
  it("offers no passkey where the API takes none", () => {
    render(<StepUpForm passkey={false} />);
    expect(codeInput()).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Use your passkey" })
    ).toBeNull();
    expect(screen.queryByText(PASSKEY)).toBeNull();
  });

  it("submits the six-digit code to the step-up action", async () => {
    action.verifyStepUpAction.mockResolvedValue({ outcome: "verified" });
    render(<StepUpForm />);

    submit("123456");

    await waitFor(() =>
      expect(action.verifyStepUpAction).toHaveBeenCalledTimes(1)
    );
    const formData = action.verifyStepUpAction.mock.calls[0]?.[1] as FormData;
    expect(formData.get("code")).toBe("123456");
  });

  it("accepts a pasted code with a space, as the server parse does", () => {
    render(<StepUpForm />);
    const input = codeInput();

    expect(input).not.toHaveAttribute("maxLength");
    expect(input).toHaveAttribute("minLength", "6");
    expect(input).toHaveAttribute("pattern", STEP_UP_CODE_PATTERN);
    expect(input).toHaveAttribute("inputMode", "numeric");
    expect(input).toHaveAttribute("autoComplete", "one-time-code");
    expect(input).toBeRequired();

    fireEvent.change(input, { target: { value: "123 456" } });
    expect(input.value).toBe("123 456");
    expect(input.checkValidity()).toBe(true);
  });

  it("moves focus to the code input when it opens", () => {
    render(<StepUpForm />);
    expect(codeInput()).toHaveFocus();
  });

  it("keeps both live regions on the page before any result", () => {
    render(<StepUpForm />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });

  it("announces the window the API granted in the status region", async () => {
    action.verifyStepUpAction.mockResolvedValue({
      outcome: "verified",
      minutes: 30,
    });
    render(<StepUpForm />);

    submit("123456");

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Verified for 30 minutes. Try again."
      )
    );
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });

  it("shows a wrong code in the alert region", async () => {
    action.verifyStepUpAction.mockResolvedValue({ outcome: "wrong-code" });
    render(<StepUpForm />);

    submit("654321");

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Problem: That code is not right or has expired"
      )
    );
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("Cancel dismisses the form without verifying anything", () => {
    render(<StepUpForm />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      screen.queryByRole("heading", { name: HEADING })
    ).not.toBeInTheDocument();
    expect(action.verifyStepUpAction).not.toHaveBeenCalled();
  });

  it("Cancel calls onCancel when the host owns the dismissal", () => {
    const onCancel = vi.fn();
    render(<StepUpForm onCancel={onCancel} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("opens again, focused, for the next refused attempt after a Cancel", () => {
    const first = { stepUp: true };
    const { rerender } = render(<StepUpForm attempt={first} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    rerender(<StepUpForm attempt={first} />);
    expect(
      screen.queryByRole("heading", { name: HEADING })
    ).not.toBeInTheDocument();

    rerender(<StepUpForm attempt={{ stepUp: true }} />);
    expect(screen.getByRole("heading", { name: HEADING })).toBeInTheDocument();
    expect(codeInput()).toHaveFocus();
  });

  it("Cancel returns focus to the element that opened the form", () => {
    function Host({ open }: { open: boolean }) {
      return (
        <main>
          <h1>Flags</h1>
          <button type="button">Create flag</button>
          {open ? <StepUpForm attempt={OPENED} /> : null}
        </main>
      );
    }
    const { rerender } = render(<Host open={false} />);
    const opener = screen.getByRole("button", { name: "Create flag" });
    opener.focus();

    rerender(<Host open />);
    expect(codeInput()).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(opener).toHaveFocus();
  });

  it("Cancel falls back to the page heading when nothing opened the form", () => {
    render(
      <main>
        <h1>Payments</h1>
        <StepUpForm />
      </main>
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("leaves only the result, and the button to press again, after a right code", async () => {
    action.verifyStepUpAction.mockResolvedValue({
      outcome: "verified",
      minutes: 10,
    });
    const onVerified = vi.fn();
    function Host({ open }: { open: boolean }) {
      return (
        <main>
          <button type="button">Create flag</button>
          {open ? (
            <StepUpForm attempt={OPENED} onVerified={onVerified} />
          ) : null}
        </main>
      );
    }
    const { rerender } = render(<Host open={false} />);
    const opener = screen.getByRole("button", { name: "Create flag" });
    opener.focus();
    rerender(<Host open />);

    submit("123456");

    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Verified for 10");
    expect(opener).toHaveFocus();
  });

  it("opens again after a right code, with no earlier result", async () => {
    action.verifyStepUpAction.mockResolvedValue({
      outcome: "verified",
      minutes: 10,
    });
    const { rerender } = render(<StepUpForm attempt={{ stepUp: true }} />);
    submit("123456");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Verified")
    );

    rerender(<StepUpForm attempt={{ stepUp: true }} />);

    expect(codeInput()).toBeInTheDocument();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });

  it("Cancel returns focus to the opener under StrictMode, whose second effect run sees the code input", () => {
    function Host({ open }: { open: boolean }) {
      return (
        <main>
          <h1>Flags</h1>
          <button type="button">Create flag</button>
          {open ? <StepUpForm attempt={OPENED} /> : null}
        </main>
      );
    }
    const { rerender } = render(
      <StrictMode>
        <Host open={false} />
      </StrictMode>
    );
    const opener = screen.getByRole("button", { name: "Create flag" });
    opener.focus();

    rerender(
      <StrictMode>
        <Host open />
      </StrictMode>
    );
    expect(codeInput()).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(opener).toHaveFocus();
  });

  it("keeps the first opener when a second refusal remounts the form with nothing focused", () => {
    function Host({ attempt }: { attempt: unknown }) {
      return (
        <main>
          <h1>Flags</h1>
          <button type="button">Create flag</button>
          {attempt ? <StepUpForm attempt={attempt} /> : null}
        </main>
      );
    }
    const { rerender } = render(<Host attempt={null} />);
    const opener = screen.getByRole("button", { name: "Create flag" });
    opener.focus();
    rerender(<Host attempt={{ stepUp: true }} />);
    expect(codeInput()).toHaveFocus();

    // The second refusal arrives after focus left the page (the body has it).
    codeInput().blur();
    expect(document.activeElement).toBe(document.body);
    rerender(<Host attempt={{ stepUp: true }} />);
    expect(codeInput()).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(opener).toHaveFocus();
  });

  it("starts afresh, focused, when a second refusal arrives while it is open", async () => {
    action.verifyStepUpAction.mockResolvedValue({ outcome: "wrong-code" });
    const { rerender } = render(<StepUpForm attempt={{ stepUp: true }} />);
    submit("000000");
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Problem:")
    );
    screen.getByRole("button", { name: "Verify code" }).focus();

    rerender(<StepUpForm attempt={{ stepUp: true }} />);

    expect(codeInput()).toHaveFocus();
    expect(codeInput().value).toBe("");
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });
});
