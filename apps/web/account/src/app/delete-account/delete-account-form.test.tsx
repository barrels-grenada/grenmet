import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { confirmItsYouAction, deleteMyAccountAction, sendConfirmCodeAction } =
  vi.hoisted(() => ({
    confirmItsYouAction: vi.fn(),
    deleteMyAccountAction: vi.fn(),
    sendConfirmCodeAction: vi.fn(),
  }));
vi.mock("./actions", () => ({
  confirmItsYouAction,
  deleteMyAccountAction,
  sendConfirmCodeAction,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/use-hydrated", () => ({ useHydrated: () => true }));

import { DeleteAccountForm } from "./delete-account-form";

const ERASE_LABEL = /Also erase my details/u;

afterEach(() => {
  cleanup();
  deleteMyAccountAction.mockReset();
  confirmItsYouAction.mockReset();
  sendConfirmCodeAction.mockReset();
});

function button(): HTMLElement {
  return screen.getByRole("button", { name: "Delete my account" });
}

function type(value: string): void {
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
    target: { value },
  });
}

function sentForm(): FormData {
  const [, data] = deleteMyAccountAction.mock.calls[0] as [unknown, FormData];
  return data;
}

describe("DeleteAccountForm", () => {
  it("stays on the page and says what is unknown when the answer is lost", async () => {
    deleteMyAccountAction.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    type("DELETE");
    fireEvent.click(button());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("we do not know if your account");
    expect(alert.textContent).toContain("Look for an email from us first");
  });

  it("says how long it can be restored, or that it cannot be undone", () => {
    const { rerender } = render(
      <DeleteAccountForm account="ann-id" email="ann@example.com" />
    );
    expect(screen.getByRole("textbox")).toHaveAccessibleDescription(
      "This deletes the account of ann@example.com. It cannot be undone."
    );
    rerender(
      <DeleteAccountForm account="ann-id" days={30} email="ann@example.com" />
    );
    expect(screen.getByRole("textbox")).toHaveAccessibleDescription(
      "This deletes the account of ann@example.com. You can restore it for 30 days. After that it cannot be undone."
    );
  });

  it("keeps the button off until DELETE is typed exactly", () => {
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    expect(button()).toBeDisabled();
    type("delete");
    expect(button()).toBeDisabled();
    type("DELETE");
    expect(button()).toBeEnabled();
  });

  it("sends the typed word and the opt-in erase", async () => {
    deleteMyAccountAction.mockResolvedValue({ status: "idle" });
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    fireEvent.click(screen.getByLabelText(ERASE_LABEL));
    type("DELETE");
    fireEvent.click(button());
    await waitFor(() => expect(deleteMyAccountAction).toHaveBeenCalled());
    expect(sentForm().get("confirmation")).toBe("DELETE");
    expect(sentForm().get("account")).toBe("ann-id");
    expect(sentForm().get("erase_business_contacts")).toBe("on");
  });

  it("says whose account it deletes", () => {
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    expect(
      screen.getByLabelText("Type DELETE to confirm")
    ).toHaveAccessibleDescription(
      "This deletes the account of ann@example.com. It cannot be undone."
    );
  });

  it("leaves the erase out unless ticked", async () => {
    deleteMyAccountAction.mockResolvedValue({ status: "idle" });
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    type("DELETE");
    fireEvent.click(button());
    await waitFor(() => expect(deleteMyAccountAction).toHaveBeenCalled());
    expect(sentForm().get("erase_business_contacts")).not.toBe("on");
  });

  it("shows a refusal and keeps the form", async () => {
    deleteMyAccountAction.mockResolvedValue({
      status: "error",
      message:
        "You are still employed. Contact HR before deleting your account.",
    });
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    type("DELETE");
    fireEvent.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You are still employed."
    );
    expect(button()).toBeInTheDocument();
  });

  it("confirms it's you on the page, with no sign-out, then deletes", async () => {
    deleteMyAccountAction
      .mockResolvedValueOnce({
        status: "reauth",
        message: "For your safety, confirm it's you before deleting.",
        hasPassword: true,
        twoStep: true,
      })
      .mockResolvedValue({ status: "idle" });
    confirmItsYouAction.mockResolvedValue({ ok: true });
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    type("DELETE");
    fireEvent.click(button());
    expect(
      await screen.findByRole("heading", { name: "Confirm it's you" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("For your safety, confirm it's you before deleting.")
    ).toBeInTheDocument();
    // No sign-out: nothing posts to the reauth route.
    expect(
      screen.queryByRole("button", { name: "Sign in again" })
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "my-password-01" },
    });
    fireEvent.change(screen.getByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await waitFor(() => expect(confirmItsYouAction).toHaveBeenCalled());
    const [sent] = confirmItsYouAction.mock.calls[0] as [FormData];
    expect(sent.get("password")).toBe("my-password-01");
    expect(sent.get("code")).toBe("123456");
    // The deletion goes on by itself, with the typed word still in place.
    await waitFor(() => expect(deleteMyAccountAction).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("heading", { name: "Confirm it's you" })
    ).not.toBeInTheDocument();
  });

  it("asks a code-only account for an emailed code", async () => {
    deleteMyAccountAction.mockResolvedValue({
      status: "reauth",
      message: "Confirm it's you.",
      hasPassword: false,
      twoStep: false,
    });
    sendConfirmCodeAction.mockResolvedValue({ ok: true });
    confirmItsYouAction.mockResolvedValue({
      ok: false,
      message: "That did not match. Check it and try again.",
    });
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    type("DELETE");
    fireEvent.click(button());
    await screen.findByRole("heading", { name: "Confirm it's you" });
    expect(screen.queryByLabelText("Account password")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Authenticator code")
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "We sent a 6-digit code"
    );
    fireEvent.change(screen.getByLabelText("Code we emailed you"), {
      target: { value: "424242" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(
      await screen.findByText("That did not match.", { exact: false })
    ).toBeInTheDocument();
    // A refused proof does not retry the deletion.
    expect(deleteMyAccountAction).toHaveBeenCalledTimes(1);
  });

  it("keeps the erase box ticked through the confirmation", async () => {
    deleteMyAccountAction
      .mockResolvedValueOnce({
        status: "reauth",
        message: "Confirm it's you.",
        hasPassword: true,
        twoStep: false,
      })
      .mockResolvedValue({ status: "idle" });
    confirmItsYouAction.mockResolvedValue({ ok: true });
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    fireEvent.click(screen.getByLabelText(ERASE_LABEL));
    type("DELETE");
    fireEvent.click(button());
    await screen.findByRole("heading", { name: "Confirm it's you" });
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "my-password-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await waitFor(() => expect(deleteMyAccountAction).toHaveBeenCalledTimes(2));
    const [, second] = deleteMyAccountAction.mock.calls[1] as [
      unknown,
      FormData,
    ];
    expect(second.get("erase_business_contacts")).toBe("on");
  });

  it("says so and lets the person retry when the confirmation call fails", async () => {
    deleteMyAccountAction.mockResolvedValue({
      status: "reauth",
      message: "Confirm it's you.",
      hasPassword: true,
      twoStep: false,
    });
    confirmItsYouAction.mockRejectedValueOnce(new Error("network down"));
    render(<DeleteAccountForm account="ann-id" email="ann@example.com" />);
    type("DELETE");
    fireEvent.click(button());
    await screen.findByRole("heading", { name: "Confirm it's you" });
    fireEvent.change(screen.getByLabelText("Account password"), {
      target: { value: "my-password-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not check that. Try again."
    );
    expect(
      screen.getByRole("button", { name: "Confirm it's you" })
    ).toBeEnabled();
  });
});
