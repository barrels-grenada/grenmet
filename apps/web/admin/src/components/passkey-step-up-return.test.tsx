// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PASSKEY_PENDING_KEY } from "@/lib/step-up";
import { PasskeyStepUpReturn } from "./passkey-step-up-return";

const actions = vi.hoisted(() => ({ redeemPasskeyStepUpAction: vi.fn() }));
vi.mock("@/app/(console)/step-up-actions", () => actions);

const PROBLEM = /^Problem: /u;

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe("PasskeyStepUpReturn", () => {
  it("does nothing when this browser sent no passkey step-up", () => {
    const { container } = render(<PasskeyStepUpReturn />);
    expect(actions.redeemPasskeyStepUpAction).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("redeems once, even under Strict Mode, and says how long it lasts", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "1");
    actions.redeemPasskeyStepUpAction.mockResolvedValue({
      outcome: "verified",
      minutes: 10,
    });
    render(
      <StrictMode>
        <PasskeyStepUpReturn />
      </StrictMode>
    );
    expect(
      await screen.findByText("Verified for 10 minutes. Try again.")
    ).toBeInTheDocument();
    expect(actions.redeemPasskeyStepUpAction).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem(PASSKEY_PENDING_KEY)).toBeNull();
  });

  it("shows a problem in words when the request is refused", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "1");
    actions.redeemPasskeyStepUpAction.mockResolvedValue({ outcome: "failed" });
    render(<PasskeyStepUpReturn />);
    expect(await screen.findByRole("alert")).toHaveTextContent(PROBLEM);
  });
});
