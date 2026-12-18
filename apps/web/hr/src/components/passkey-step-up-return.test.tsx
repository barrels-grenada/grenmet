// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PASSKEY_PENDING_KEY } from "@/lib/hr-passkey-step-up-shared";

const redeem = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
vi.mock("@/app/passkey-step-up-actions", () => ({
  redeemPasskeyStepUpAction: redeem,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { PasskeyStepUpReturn } = await import("./passkey-step-up-return");

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("PasskeyStepUpReturn", () => {
  it("does nothing when this browser sent no passkey step-up", () => {
    render(<PasskeyStepUpReturn />);
    expect(redeem).not.toHaveBeenCalled();
  });

  it("redeems once and goes back to the payroll screen that asked", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "/gms/payroll/rates");
    redeem.mockResolvedValue("verified");
    render(<PasskeyStepUpReturn />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/gms/payroll/rates")
    );
    expect(redeem).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem(PASSKEY_PENDING_KEY)).toBeNull();
  });

  it("never follows a return path that leaves the app", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "//evil.test/x");
    redeem.mockResolvedValue("verified");
    render(<PasskeyStepUpReturn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("says so when the request could not be redeemed", async () => {
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "/gms/payroll/rates");
    redeem.mockResolvedValue("failed");
    render(<PasskeyStepUpReturn />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Problem:"
    );
    expect(replace).not.toHaveBeenCalled();
  });
});
