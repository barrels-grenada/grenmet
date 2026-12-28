// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RedirectBoundary } from "next/dist/client/components/redirect-boundary";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import { ANN, onAnnsPage } from "@/test/on-page";
import { addAccountPassword, sendAddPasswordCodeAction } from "../actions";
import { AddPasswordForm } from "./add-password-form";

const CODE_BUTTON = /Email me a code/u;
const SENT_NOTICE = /We sent a 6-digit code to me@example.test/u;

const CONFIRM_LABEL = /Confirm/u;

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("../actions", () => ({
  addAccountPassword: vi.fn(),
  sendAddPasswordCodeAction: vi.fn(),
}));

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function fillPasswords(value = "a-brand-new-passphrase-01") {
  fill("New password", value);
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("AddPasswordForm", () => {
  it("adds the password in one step right after a code sign-in, asking for no code", async () => {
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "added" });
    render(<AddPasswordForm email="me@example.test" proofFresh />, onAnnsPage);

    expect(screen.queryByText(CODE_BUTTON)).not.toBeInTheDocument();
    expect(
      screen.getByLabelText("New password").closest("form")
    ).toHaveAttribute("method", "post");
    fillPasswords();
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));

    await waitFor(() =>
      expect(addAccountPassword).toHaveBeenCalledWith(
        "a-brand-new-passphrase-01",
        undefined,
        ANN
      )
    );
    expect(await screen.findByText("Password added")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Back to security" })
    ).toHaveAttribute("href", "/security");
    expect(sendAddPasswordCodeAction).not.toHaveBeenCalled();
  });

  it("asks for one password field and no confirmation", () => {
    render(<AddPasswordForm email="me@example.test" proofFresh />, onAnnsPage);
    expect(screen.getByLabelText("New password")).toBeVisible();
    expect(screen.queryByLabelText(CONFIRM_LABEL)).not.toBeInTheDocument();
  });

  it("for an older sign-in, emails a code inline and sends it with the password", async () => {
    vi.mocked(sendAddPasswordCodeAction).mockResolvedValue({
      error: null,
      codeSent: true,
    });
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "added" });
    render(
      <AddPasswordForm email="me@example.test" proofFresh={false} />,
      onAnnsPage
    );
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
        "123456",
        ANN
      )
    );
    expect(sendAddPasswordCodeAction).toHaveBeenCalledWith(ANN);
    expect(await screen.findByText("Password added")).toBeVisible();
  });

  it("keeps the form and says so when the code cannot be sent", async () => {
    vi.mocked(sendAddPasswordCodeAction).mockRejectedValueOnce(
      new Error("offline")
    );
    render(
      <AddPasswordForm email="me@example.test" proofFresh={false} />,
      onAnnsPage
    );
    fillPasswords();
    fireEvent.click(screen.getByRole("button", { name: CODE_BUTTON }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to send a code. Try again."
    );
    expect(screen.getByLabelText("New password")).toHaveValue(
      "a-brand-new-passphrase-01"
    );
  });

  it.each([
    ["asking for a code", false, CODE_BUTTON],
    ["adding the password", true, "Add password"],
  ])(
    "leaves the redirect to sign-in to the framework when the session ended while %s",
    async (_step, proofFresh, button) => {
      const toSignIn = async () => redirect("/signin");
      vi.mocked(sendAddPasswordCodeAction).mockImplementationOnce(toSignIn);
      vi.mocked(addAccountPassword).mockImplementationOnce(toSignIn);
      const router = { push: vi.fn(), replace: vi.fn() };
      render(
        <AppRouterContext value={router as never}>
          <RedirectBoundary>
            <AddPasswordForm email="me@example.test" proofFresh={proofFresh} />
          </RedirectBoundary>
        </AppRouterContext>
      );
      fillPasswords();
      fireEvent.click(screen.getByRole("button", { name: button }));
      await waitFor(() =>
        expect(router.replace).toHaveBeenCalledWith("/signin", {})
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("shows the code step when the proof ran out while the form was open", async () => {
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "needs_code" });
    render(<AddPasswordForm email="me@example.test" proofFresh />, onAnnsPage);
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
    render(<AddPasswordForm email="me@example.test" proofFresh />, onAnnsPage);
    fillPasswords();
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That password has appeared in a data breach."
    );
    expect(screen.queryByText("Password added")).not.toBeInTheDocument();
  });

  it("asks a new member of staff for 15 characters and then goes on", async () => {
    vi.mocked(addAccountPassword).mockResolvedValue({ status: "added" });
    const replace = vi.fn();
    render(
      <AppRouterContext
        value={
          { replace } as unknown as React.ContextType<typeof AppRouterContext>
        }
      >
        <AddPasswordForm
          doneHref="/work?new=1"
          email="me@example.test"
          minLength={15}
          proofFresh
        />
      </AppRouterContext>,
      onAnnsPage
    );
    fillPasswords("fourteen-chars");
    fireEvent.submit(
      screen.getByLabelText("New password").closest("form") as HTMLFormElement
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Use at least 15 characters."
    );
    expect(addAccountPassword).not.toHaveBeenCalled();

    fillPasswords("fifteen-chars-x");
    fireEvent.click(screen.getByRole("button", { name: "Add password" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/work?new=1"));
  });
});
