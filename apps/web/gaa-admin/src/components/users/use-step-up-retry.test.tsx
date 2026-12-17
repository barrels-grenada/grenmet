import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import { useStepUpRetry } from "./use-step-up-retry";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

function Host() {
  const { ask, prompt } = useStepUpRetry();
  return (
    <>
      <button onClick={() => ask(() => undefined)} type="button">
        Save
      </button>
      {prompt}
    </>
  );
}

afterEach(cleanup);

describe("useStepUpRetry prompt", () => {
  it("asks the passkey for the access action, never the pay one", async () => {
    vi.mocked(startPasskeyStepUpAction).mockResolvedValue({
      outcome: "unavailable",
    });
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() =>
      expect(startPasskeyStepUpAction).toHaveBeenCalledWith("other_admin")
    );
    expect(startPasskeyStepUpAction).not.toHaveBeenCalledWith("view_pay");
  });
});
