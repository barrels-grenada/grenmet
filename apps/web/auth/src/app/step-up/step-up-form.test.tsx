// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StepUpForm } from "./step-up-form";
import { FAILED_TEXT } from "./step-up-state";

const calls = vi.hoisted(() => ({
  describeStepUpAction: vi.fn(),
  stepUpOptionsAction: vi.fn(),
  stepUpVerifyAction: vi.fn(),
  startAuthentication: vi.fn(),
}));

vi.mock("./actions", () => ({
  describeStepUpAction: calls.describeStepUpAction,
  stepUpOptionsAction: calls.stepUpOptionsAction,
  stepUpVerifyAction: calls.stepUpVerifyAction,
}));
vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: calls.startAuthentication,
}));

const REQUEST_ID = "q".repeat(40);
const WANTS = /asks you to approve: Change who has access to Barrels apps/u;
const NEEDS_LINK = /needs the approval link/u;
const assign = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", `/step-up#request=${REQUEST_ID}`);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, hash: `#request=${REQUEST_ID}`, assign },
  });
  calls.describeStepUpAction.mockResolvedValue({
    ok: true,
    appLabel: "Barrels admin",
    action: "Change who has access to Barrels apps or roles",
  });
});

describe("StepUpForm", () => {
  it("names the app and the action before anything is asked of the passkey", async () => {
    render(<StepUpForm />);
    expect(await screen.findByText(WANTS)).toBeInTheDocument();
    expect(calls.describeStepUpAction).toHaveBeenCalledWith(REQUEST_ID);
    expect(calls.startAuthentication).not.toHaveBeenCalled();
  });

  it("runs the passkey with the server's options, verifies, and returns", async () => {
    calls.stepUpOptionsAction.mockResolvedValue({
      ok: true,
      options: { challenge: "c" },
    });
    calls.startAuthentication.mockResolvedValue({ id: "cred" });
    calls.stepUpVerifyAction.mockResolvedValue({
      ok: true,
      returnUrl: "https://admin.test/",
    });
    render(<StepUpForm />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve with your passkey" })
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://admin.test/")
    );
    expect(calls.startAuthentication).toHaveBeenCalledWith({
      optionsJSON: { challenge: "c" },
    });
    expect(calls.stepUpVerifyAction).toHaveBeenCalledWith(REQUEST_ID, {
      id: "cred",
    });
  });

  it("says so when the passkey prompt is cancelled and does not return", async () => {
    calls.stepUpOptionsAction.mockResolvedValue({ ok: true, options: {} });
    calls.startAuthentication.mockRejectedValue(new Error("NotAllowedError"));
    render(<StepUpForm />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve with your passkey" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("did not work");
    expect(calls.stepUpVerifyAction).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("step-up shows the failure text when describe rejects", async () => {
    calls.describeStepUpAction.mockRejectedValueOnce(new Error("offline"));
    render(<StepUpForm />);

    expect((await screen.findByRole("alert")).textContent).toBe(FAILED_TEXT);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(calls.describeStepUpAction).toHaveBeenCalledTimes(1);
    expect(calls.stepUpOptionsAction).not.toHaveBeenCalled();
  });

  it("asks to sign in when the account session is missing", async () => {
    calls.describeStepUpAction.mockResolvedValue({
      ok: false,
      reason: "sign-in",
    });
    render(<StepUpForm />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign in here");
  });

  it("needs the link from the admin console when there is no request id", async () => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, hash: "", assign },
    });
    render(<StepUpForm />);
    expect(await screen.findByText(NEEDS_LINK)).toBeInTheDocument();
    expect(calls.describeStepUpAction).not.toHaveBeenCalled();
  });
});
