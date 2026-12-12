// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PASSKEY_PENDING_KEY,
  STEP_UP_NOTICE,
  STEP_UP_PROBLEM_TEXT,
} from "@/lib/step-up";
import { StepUpPrompt } from "./step-up-prompt";

const router = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));
vi.mock("@/app/(console)/step-up-actions", () => actions);

const NOT_AVAILABLE = /A passkey step-up is not available/u;

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(
    null,
    "",
    `/flags?notice=${STEP_UP_NOTICE}&page=2`
  );
});

describe("StepUpPrompt", () => {
  it.each([undefined, "payout-recorded", ""])(
    "renders nothing for the notice %j",
    (code) => {
      const { container } = render(<StepUpPrompt code={code} />);
      expect(container).toBeEmptyDOMElement();
    }
  );

  it("shows the problem and the code form, focused, for the step-up notice", () => {
    render(<StepUpPrompt code={STEP_UP_NOTICE} />);
    expect(
      screen.getByText(`Problem: ${STEP_UP_PROBLEM_TEXT}`)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Confirm it's you" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Authenticator code")).toHaveFocus();
  });

  it("offers the passkey beside the code and starts the passkey step-up", async () => {
    actions.startPasskeyStepUpAction.mockResolvedValue({ outcome: "idle" });
    render(<StepUpPrompt code={STEP_UP_NOTICE} />);
    expect(screen.getByLabelText("Authenticator code")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));

    await waitFor(() =>
      expect(actions.startPasskeyStepUpAction).toHaveBeenCalledOnce()
    );
    expect(window.sessionStorage.getItem(PASSKEY_PENDING_KEY)).toBe("1");
  });

  it("says in words when the account has no passkey step-up", async () => {
    actions.startPasskeyStepUpAction.mockResolvedValue({
      outcome: "passkey-unavailable",
    });
    render(<StepUpPrompt code={STEP_UP_NOTICE} />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    expect(await screen.findByText(NOT_AVAILABLE)).toBeInTheDocument();
  });

  it("Cancel drops only the notice from the address", () => {
    render(<StepUpPrompt code={STEP_UP_NOTICE} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(router.replace).toHaveBeenCalledWith("/flags?page=2", {
      scroll: false,
    });
  });

  it("shows the form again for the next refusal after a Cancel", () => {
    const { rerender } = render(<StepUpPrompt code={STEP_UP_NOTICE} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // The replace drops the notice; a later refusal redirects with it again.
    rerender(<StepUpPrompt code={undefined} />);
    rerender(<StepUpPrompt code={STEP_UP_NOTICE} />);

    expect(screen.getByLabelText("Authenticator code")).toHaveFocus();
  });
});
