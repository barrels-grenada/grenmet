import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import { PASSKEY_PENDING_KEY } from "@/lib/passkey-step-up-shared";
import { PayrollStepUpForm } from "./payroll-step-up";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const assign = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  vi.stubGlobal("location", {
    ...window.location,
    assign,
    pathname: "/hr/payroll",
    search: "?x=1",
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PayrollStepUpForm passkey button", () => {
  it("notes the page to return to, then opens the auth page", async () => {
    vi.mocked(startPasskeyStepUpAction).mockResolvedValue({
      outcome: "redirect",
      url: "https://auth.test/step-up#request=req-1",
    });
    render(<PayrollStepUpForm />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        "https://auth.test/step-up#request=req-1"
      )
    );
    expect(window.sessionStorage.getItem(PASSKEY_PENDING_KEY)).toBe(
      "/hr/payroll?x=1"
    );
  });

  it("asks for the pay action by default and the access action when the caller says so", async () => {
    vi.mocked(startPasskeyStepUpAction).mockResolvedValue({
      outcome: "unavailable",
    });
    const { unmount } = render(<PayrollStepUpForm />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() =>
      expect(startPasskeyStepUpAction).toHaveBeenLastCalledWith("view_pay")
    );
    unmount();
    render(<PayrollStepUpForm action="other_admin" />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    await waitFor(() =>
      expect(startPasskeyStepUpAction).toHaveBeenLastCalledWith("other_admin")
    );
  });

  it("says a passkey is unavailable and leaves no return note", async () => {
    vi.mocked(startPasskeyStepUpAction).mockResolvedValue({
      outcome: "unavailable",
    });
    render(<PayrollStepUpForm />);
    fireEvent.click(screen.getByRole("button", { name: "Use your passkey" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "passkey step-up is not available"
    );
    expect(assign).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(PASSKEY_PENDING_KEY)).toBeNull();
  });

  it("sends the code form with post", () => {
    render(<PayrollStepUpForm />);
    const code = screen.getByLabelText<HTMLInputElement>("Authenticator code");
    expect(code.form?.method).toBe("post");
  });
});
