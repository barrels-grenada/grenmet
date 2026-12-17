import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redeemPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import { PASSKEY_PENDING_KEY } from "@/lib/passkey-step-up-shared";
import { PasskeyStepUpReturn } from "./passkey-step-up-return";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("PasskeyStepUpReturn", () => {
  it("does nothing when this browser sent no passkey step-up", () => {
    render(<PasskeyStepUpReturn />);
    expect(redeemPasskeyStepUpAction).not.toHaveBeenCalled();
  });

  it("redeems once and goes back to the screen that asked", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "/hr/payroll");
    vi.mocked(redeemPasskeyStepUpAction).mockResolvedValue("verified");
    render(<PasskeyStepUpReturn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hr/payroll"));
    expect(redeemPasskeyStepUpAction).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem(PASSKEY_PENDING_KEY)).toBeNull();
  });

  it("never follows a return path that leaves the app", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "//evil.test/x");
    vi.mocked(redeemPasskeyStepUpAction).mockResolvedValue("verified");
    render(<PasskeyStepUpReturn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("says so when the request could not be redeemed", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "/hr/payroll");
    vi.mocked(redeemPasskeyStepUpAction).mockResolvedValue("failed");
    render(<PasskeyStepUpReturn />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Problem:"
    );
    expect(replace).not.toHaveBeenCalled();
  });
});
