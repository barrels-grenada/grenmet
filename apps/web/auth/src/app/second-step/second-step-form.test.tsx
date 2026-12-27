// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SecondStepForm } from "./second-step-form";
import { localReturnTo } from "./second-step-state";

const calls = vi.hoisted(() => ({
  secondStepOptionsAction: vi.fn(),
  secondStepVerifyAction: vi.fn(),
  secondStepRecoveryAction: vi.fn(),
  startAuthentication: vi.fn(),
}));
vi.mock("./actions", () => ({
  secondStepOptionsAction: calls.secondStepOptionsAction,
  secondStepVerifyAction: calls.secondStepVerifyAction,
  secondStepRecoveryAction: calls.secondStepRecoveryAction,
}));
vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: calls.startAuthentication,
}));

const assign = vi.fn();
const RETURN_TO = "/continue?app=barrels-admin&state=abc";

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
});

describe("SecondStepForm", () => {
  it("runs the passkey with the server's options, verifies, then goes back", async () => {
    calls.secondStepOptionsAction.mockResolvedValue({
      ok: true,
      options: { challenge: "c" },
    });
    calls.startAuthentication.mockResolvedValue({ id: "cred" });
    calls.secondStepVerifyAction.mockResolvedValue({ ok: true });
    render(<SecondStepForm account="ann" returnTo={RETURN_TO} />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(RETURN_TO));
    expect(calls.startAuthentication).toHaveBeenCalledWith({
      optionsJSON: { challenge: "c" },
    });
    expect(calls.secondStepVerifyAction).toHaveBeenCalledWith(
      { id: "cred" },
      "ann"
    );
  });

  it("goes on without the passkey prompt when the step is already passed", async () => {
    calls.secondStepOptionsAction.mockResolvedValue({
      ok: true,
      alreadyDone: true,
    });
    render(<SecondStepForm account="ann" returnTo={RETURN_TO} />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(RETURN_TO));
    expect(calls.startAuthentication).not.toHaveBeenCalled();
  });

  it("stays put and says so when the passkey prompt is cancelled", async () => {
    calls.secondStepOptionsAction.mockResolvedValue({ ok: true, options: {} });
    calls.startAuthentication.mockRejectedValue(new Error("NotAllowedError"));
    render(<SecondStepForm account="ann" returnTo={RETURN_TO} />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("did not work")
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("sends a recovery code and goes back on success", async () => {
    calls.secondStepRecoveryAction.mockResolvedValue({ ok: true });
    render(<SecondStepForm account="ann" returnTo={RETURN_TO} />);
    fireEvent.change(screen.getByLabelText("Or a saved recovery code"), {
      target: { value: "ABCDEF123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use recovery code" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(RETURN_TO));
    expect(calls.secondStepRecoveryAction).toHaveBeenCalledWith(
      "ABCDEF123456",
      "ann"
    );
  });

  it.each(["options", "verify", "recovery"] as const)(
    "asks who is signing in when another account is signed in at %s",
    async (step) => {
      const other = { ok: false, reason: "other-account" };
      calls.secondStepOptionsAction.mockResolvedValue(
        step === "options" ? other : { ok: true, options: {} }
      );
      calls.startAuthentication.mockResolvedValue({ id: "cred" });
      calls.secondStepVerifyAction.mockResolvedValue(other);
      calls.secondStepRecoveryAction.mockResolvedValue(other);
      render(<SecondStepForm account="ann" returnTo={RETURN_TO} />);
      fireEvent.change(screen.getByLabelText("Or a saved recovery code"), {
        target: { value: "ABCDEF123456" },
      });
      fireEvent.click(
        screen.getByRole("button", {
          name: step === "recovery" ? "Use recovery code" : "Use your passkey",
        })
      );
      await waitFor(() =>
        expect(assign).toHaveBeenCalledWith(
          `/?ask=1&returnTo=${encodeURIComponent(RETURN_TO)}`
        )
      );
      expect(assign).toHaveBeenCalledTimes(1);
    }
  );

  it("says the account is locked after too many tries", async () => {
    calls.secondStepRecoveryAction.mockResolvedValue({
      ok: false,
      reason: "locked",
    });
    render(<SecondStepForm account="ann" returnTo={RETURN_TO} />);
    fireEvent.change(screen.getByLabelText("Or a saved recovery code"), {
      target: { value: "ABCDEF123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use recovery code" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Too many")
    );
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("localReturnTo", () => {
  it.each([
    ["/continue?app=a&state=b", "/continue?app=a&state=b"],
    ["https://evil.test/", "/"],
    ["//evil.test/", "/"],
    ["/a\\b", "/"],
    ["/a\nb", "/"],
    ["/\\evil.com", "/"],
    ["/%2F%2Fevil.com", "/"],
    ["/%5Cevil.com", "/"],
    ["javascript:alert(1)", "/"],
    ["\u0000/x", "/"],
    ["/a\u0007b", "/"],
    ["", "/"],
    ["/a%0Ab", "/"],
    [null, "/"],
    ["/apps/x?y=1", "/apps/x?y=1"],
  ])("%j -> %j", (input, expected) => {
    expect(localReturnTo(input)).toBe(expected);
  });
});
