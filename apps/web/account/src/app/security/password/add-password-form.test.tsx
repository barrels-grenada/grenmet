// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addAccountPassword, sendAddPasswordCodeAction } from "../actions";
import { AddPasswordForm } from "./add-password-form";

const CODE_BUTTON = /Email me a code/u;
const SENT_NOTICE = /We sent a 6-digit code to me@example.test/u;

const CONFIRM_LABEL = /Confirm/u;

vi.mock("../actions", () => ({
  addAccountPassword: vi.fn(),
  sendAddPasswordCodeAction: vi.fn(),
}));

// jsdom has no layout: the one-time-code input calls elementFromPoint when it is
// focused (autoFocus), so give it a stub. Not an app behaviour.
if (!("elementFromPoint" in document)) {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => null,
  });
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function fillPasswords(value = "a-brand-new-passphrase-01") {
  fill("New password", value);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AddPasswordForm", () => {
  it("adds the password in one step right after a code sign-in, asking for no code", async () => {
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "added" });
    render(<AddPasswordForm email="me@example.test" proofFresh />);

    expect(screen.queryByText(CODE_BUTTON)).not.toBeInTheDocument();
    fillPasswords();
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));

    await waitFor(() =>
      expect(addAccountPassword).toHaveBeenCalledWith(
        "a-brand-new-passphrase-01",
        undefined
      )
    );
    expect(await screen.findByText("Password added")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Back to security" })
    ).toHaveAttribute("href", "/security");
    expect(sendAddPasswordCodeAction).not.toHaveBeenCalled();
  });

  it("asks for one password field and no confirmation", () => {
    render(<AddPasswordForm email="me@example.test" proofFresh />);
    expect(screen.getByLabelText("New password")).toBeVisible();
    expect(screen.queryByLabelText(CONFIRM_LABEL)).not.toBeInTheDocument();
  });

  it("for an older sign-in, emails a code inline and sends it with the password", async () => {
    vi.mocked(sendAddPasswordCodeAction).mockResolvedValue({
      error: null,
      codeSent: true,
    });
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "added" });
    render(<AddPasswordForm email="me@example.test" proofFresh={false} />);
    fillPasswords();

    fireEvent.click(screen.getByRole("button", { name: "Add password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter the 6-digit code we emailed you."
    );
    expect(addAccountPassword).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(await screen.findByText(SENT_NOTICE)).toBeVisible();
    fireEvent.change(screen.getByLabelText("6-digit code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));

    await waitFor(() =>
      expect(addAccountPassword).toHaveBeenCalledWith(
        "a-brand-new-passphrase-01",
        "123456"
      )
    );
    expect(await screen.findByText("Password added")).toBeVisible();
  });

  it("shows the code step when the proof ran out while the form was open", async () => {
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "needs_code" });
    render(<AddPasswordForm email="me@example.test" proofFresh />);
    fillPasswords();
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "we need to check it is you"
    );
    expect(
      screen.getByRole("button", { name: "Email me a code" })
    ).toBeVisible();
    expect(screen.queryByText("Password added")).not.toBeInTheDocument();
  });

  it("shows the server's reason and does not claim success when it refuses", async () => {
    vi.mocked(addAccountPassword).mockResolvedValue({
      status: "error",
      error: "That password has appeared in a data breach.",
    });
    render(<AddPasswordForm email="me@example.test" proofFresh />);
    fillPasswords();
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That password has appeared in a data breach."
    );
    expect(screen.queryByText("Password added")).not.toBeInTheDocument();
  });
});
