// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmItsYouAction } from "@/app/delete-account/actions";
import { ANN, onAnnsPage } from "@/test/on-page";
import { changeAccountPassword } from "../actions";
import { ChangePasswordForm } from "./change-password-form";

vi.mock("../actions", () => ({ changeAccountPassword: vi.fn() }));
vi.mock("@/app/delete-account/actions", () => ({
  confirmItsYouAction: vi.fn(),
  sendConfirmCodeAction: vi.fn(),
}));
vi.mock("@/lib/use-hydrated", () => ({ useHydrated: () => true }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("ChangePasswordForm", () => {
  it("asks only for the new password and keeps this device signed in", async () => {
    vi.mocked(changeAccountPassword).mockResolvedValue({
      status: "ok",
      value: {},
    } as never);
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    expect(
      screen.getByLabelText("New password").closest("form")
    ).toHaveAttribute("method", "post");
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() =>
      expect(changeAccountPassword).toHaveBeenCalledWith(
        "new-password-4567",
        ANN
      )
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "You're still signed in here"
    );
    expect(
      screen.queryByRole("link", { name: "Sign in with your new password" })
    ).not.toBeInTheDocument();
  });

  it("asks Confirm it's you inline, then goes on with the typed password", async () => {
    vi.mocked(changeAccountPassword)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce({ status: "ok", value: {} } as never);
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByRole("region", { name: "Confirm it's you" })
    ).toHaveTextContent("Confirm first.");
    fill("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));

    await waitFor(() => expect(changeAccountPassword).toHaveBeenCalledTimes(2));
    expect(changeAccountPassword).toHaveBeenLastCalledWith(
      "new-password-4567",
      ANN
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Password changed"
    );
  });

  it("confirm gate reports a rejected replay to the caller", async () => {
    vi.mocked(changeAccountPassword)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockRejectedValueOnce(new Error("offline"));
    vi.mocked(confirmItsYouAction).mockResolvedValueOnce({ ok: true });
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    await screen.findByRole("region", { name: "Confirm it's you" });
    fill("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Password change failed. Try again."
    );
    expect(changeAccountPassword).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("region", { name: "Confirm it's you" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Change password" })
    ).toBeEnabled();
  });

  it("sends the password that the field shows when Confirm it's you is accepted", async () => {
    vi.mocked(changeAccountPassword)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce({ status: "ok", value: {} } as never);
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByRole("region", { name: "Confirm it's you" });
    expect(
      screen.getByRole("button", { name: "Change password" })
    ).toBeDisabled();
    fill("New password", "another-password-89");
    fill("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(await screen.findByText("Password changed")).toBeVisible();
    expect(changeAccountPassword).toHaveBeenLastCalledWith(
      "another-password-89",
      ANN
    );
  });

  it("takes the password when the confirmation is sent and locks the field until the answer", async () => {
    let accept: (result: { ok: true }) => void = () => undefined;
    vi.mocked(changeAccountPassword)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce({ status: "ok", value: {} } as never);
    vi.mocked(confirmItsYouAction).mockReturnValueOnce(
      new Promise((resolve) => {
        accept = resolve;
      })
    );
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByRole("region", { name: "Confirm it's you" });
    expect(screen.getByLabelText("New password")).not.toHaveAttribute(
      "readonly"
    );
    fill("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(screen.getByLabelText("New password")).toHaveAttribute("readonly");
    fill("New password", "half");
    accept({ ok: true });
    expect(await screen.findByText("Password changed")).toBeVisible();
    expect(changeAccountPassword).toHaveBeenLastCalledWith(
      "new-password-4567",
      ANN
    );
  });

  it("unlocks the field when the confirmation is refused", async () => {
    vi.mocked(changeAccountPassword).mockResolvedValueOnce({
      status: "confirm",
      message: "Confirm first.",
    });
    let refuse: (result: { ok: false; message: string }) => void = () =>
      undefined;
    vi.mocked(confirmItsYouAction).mockReturnValueOnce(
      new Promise((resolve) => {
        refuse = resolve;
      })
    );
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByRole("region", { name: "Confirm it's you" });
    fill("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(screen.getByLabelText("New password")).toHaveAttribute("readonly");
    refuse({ ok: false, message: "Not accepted." });
    expect(await screen.findByText("Not accepted.")).toBeVisible();
    await waitFor(() =>
      expect(screen.getByLabelText("New password")).not.toHaveAttribute(
        "readonly"
      )
    );
    expect(changeAccountPassword).toHaveBeenCalledOnce();
  });

  it("sends no confirmation while the new password fails the form's check", async () => {
    vi.mocked(changeAccountPassword).mockResolvedValueOnce({
      status: "confirm",
      message: "Confirm first.",
    });
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByRole("region", { name: "Confirm it's you" });
    // jsdom knows no minimum length; an empty required field fails the same check.
    fill("New password", "");
    fill("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(confirmItsYouAction).not.toHaveBeenCalled();
    expect(changeAccountPassword).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("button", { name: "Confirm it's you" })
    ).toBeEnabled();
  });

  it("shows the refusal and does not claim success", async () => {
    vi.mocked(changeAccountPassword).mockResolvedValue({
      status: "error",
      message: "That did not work. Try again in a moment.",
    });
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That did not work"
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("falls back to one sentence when the action itself fails", async () => {
    vi.mocked(changeAccountPassword).mockRejectedValue(new Error("down"));
    render(<ChangePasswordForm twoStep={false} />, onAnnsPage);
    fill("New password", "new-password-4567");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Password change failed. Try again."
    );
  });
});
