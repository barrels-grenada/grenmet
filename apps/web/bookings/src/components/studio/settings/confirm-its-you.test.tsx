import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  finishLogoUploadAction: vi.fn(),
  saveProfileAction: vi.fn(),
  startLogoUploadAction: vi.fn(),
}));
vi.mock("@/app/studio/[orgSlug]/settings/actions", () => actions);

const confirm = vi.hoisted(() => ({
  confirmItsYouAction: vi.fn(),
  confirmNeedsAction: vi.fn(),
  sendConfirmCodeAction: vi.fn(),
}));
vi.mock("@/app/studio/[orgSlug]/settings/confirm-actions", () => confirm);

import { ProfileForm } from "./profile-form";

const ADDRESS = /Booking address/u;
const PASSWORD = "Account password";
const EMAIL_CODE = "Code we emailed you";
const AUTH_CODE = "Authenticator code";
const SAVE = "Save profile";
const CODE_SENT = /We sent a 6-digit code/u;
const CONFIRM_AND_SAVE = "Confirm it's you and save";
const REFUSED = {
  status: "error",
  kind: "confirm_required",
  message:
    "For your safety, confirm it's you before changing payment settings.",
  nextStep: "Confirm it's you below, and the change is saved.",
};

function renderForm() {
  render(
    <ProfileForm orgSlug="sea-salt" profile={null} suggestedName="Sea Salt" />
  );
  fireEvent.change(screen.getByLabelText(ADDRESS), {
    target: { value: "my-salon" },
  });
}

describe("Confirm it's you under a refused payment-setting save", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    confirm.confirmNeedsAction.mockResolvedValue({
      ok: true,
      hasPassword: true,
      twoStep: false,
    });
  });

  it("asks for the password, then saves again with what was typed", async () => {
    actions.saveProfileAction
      .mockResolvedValueOnce(REFUSED)
      .mockResolvedValueOnce({ status: "success", message: "Profile saved." });
    confirm.confirmItsYouAction.mockResolvedValue({ ok: true });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));

    fireEvent.change(await screen.findByLabelText(PASSWORD), {
      target: { value: "correct horse" },
    });
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_AND_SAVE }));

    await waitFor(() =>
      expect(actions.saveProfileAction).toHaveBeenCalledTimes(2)
    );
    const proof = confirm.confirmItsYouAction.mock.calls[0]?.[0] as FormData;
    expect(proof.get("password")).toBe("correct horse");
    const saved = actions.saveProfileAction.mock.calls[1]?.[2] as FormData;
    expect(saved.get("publicSlug")).toBe("my-salon");
    // The proof's fields are never part of the settings save.
    expect(saved.has("password")).toBe(false);
    expect(await screen.findByText("Profile saved.")).toBeInTheDocument();
  });

  it("a wrong password shows the API's words and does not save again", async () => {
    actions.saveProfileAction.mockResolvedValue(REFUSED);
    confirm.confirmItsYouAction.mockResolvedValue({
      ok: false,
      message: "That password is not right.",
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    fireEvent.change(await screen.findByLabelText(PASSWORD), {
      target: { value: "nope" },
    });
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_AND_SAVE }));
    expect(
      await screen.findByText("That password is not right.")
    ).toBeInTheDocument();
    expect(actions.saveProfileAction).toHaveBeenCalledTimes(1);
  });

  it("an account with no password asks for an emailed code, and two-step for the app's", async () => {
    actions.saveProfileAction.mockResolvedValue(REFUSED);
    confirm.confirmNeedsAction.mockResolvedValue({
      ok: true,
      hasPassword: false,
      twoStep: true,
    });
    confirm.sendConfirmCodeAction.mockResolvedValue({ ok: true });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    expect(await screen.findByLabelText(EMAIL_CODE)).toBeInTheDocument();
    expect(screen.getByLabelText(AUTH_CODE)).toBeInTheDocument();
    expect(screen.queryByLabelText(PASSWORD)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(await screen.findByText(CODE_SENT)).toBeInTheDocument();
  });

  it("is not shown for another refusal", async () => {
    actions.saveProfileAction.mockResolvedValue({
      status: "error",
      kind: "invalid",
      message: "Address in use.",
      nextStep: "Fix it.",
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    expect(await screen.findByText("Address in use.")).toBeInTheDocument();
    expect(screen.queryByLabelText(PASSWORD)).toBeNull();
    expect(confirm.confirmNeedsAction).not.toHaveBeenCalled();
  });

  it("says so when the account's needs cannot be read", async () => {
    actions.saveProfileAction.mockResolvedValue(REFUSED);
    confirm.confirmNeedsAction.mockResolvedValue({
      ok: false,
      message: "We could not check that. Try again in a moment.",
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    expect(
      await screen.findByText("We could not check that. Try again in a moment.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CONFIRM_AND_SAVE })).toBeNull();
  });
});
