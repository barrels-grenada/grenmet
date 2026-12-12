// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmItsYouAction } from "@/app/delete-account/actions";
import { changeEmailAction } from "./actions";
import { EmailChangeSettings } from "./email-change-settings";

vi.mock("./actions", () => ({ changeEmailAction: vi.fn() }));
vi.mock("@/app/delete-account/actions", () => ({
  confirmItsYouAction: vi.fn(),
  sendConfirmCodeAction: vi.fn(),
}));
vi.mock("@/lib/use-hydrated", () => ({ useHydrated: () => true }));

// jsdom has no layout: the one-time-code input calls elementFromPoint when it is
// focused (autoFocus), so give it a stub. Not an app behaviour.
if (!("elementFromPoint" in document)) {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => null,
  });
}

const TELL_OLD_ADDRESS = /We will email old@example\.com to tell it/u;
const STAY_SIGNED_IN = /you stay signed in here/u;
const OLD_EMAIL = "old@example.com";
const NEW_EMAIL = "new@example.com";

function typeInto(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function openForm() {
  fireEvent.click(screen.getByRole("button", { name: "Change email" }));
}

function submitChange() {
  fireEvent.click(screen.getByRole("button", { name: "Send me a code" }));
}

/** The FormData the change action received on its call number `index`. */
function submittedFields(index = -1): FormData {
  const call = vi.mocked(changeEmailAction).mock.calls.at(index);
  if (!call) throw new Error("changeEmailAction was not called");
  return call[1];
}

function renderOpen(props: { hasPassword?: boolean; twoStep?: boolean } = {}) {
  render(
    <EmailChangeSettings
      currentEmail={OLD_EMAIL}
      hasPassword={props.hasPassword ?? true}
      twoStep={props.twoStep ?? false}
    />
  );
  openForm();
}

describe("EmailChangeSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the address they sign in with and keeps the form closed until asked", () => {
    render(
      <EmailChangeSettings
        currentEmail={OLD_EMAIL}
        hasPassword
        twoStep={false}
      />
    );
    expect(
      screen.getByText(`You sign in with ${OLD_EMAIL}.`)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("New email address")).toBeNull();
    openForm();
    expect(screen.getByLabelText("New email address")).toHaveFocus();
  });

  it("keeps the change button at a 44px tap target on phones", () => {
    render(
      <EmailChangeSettings
        currentEmail={OLD_EMAIL}
        hasPassword
        twoStep={false}
      />
    );
    expect(screen.getByRole("button", { name: "Change email" })).toHaveClass(
      "min-h-11",
      "md:min-h-0"
    );
  });

  it("says this device stays signed in and the old address is told", () => {
    renderOpen();
    expect(screen.getByText(TELL_OLD_ADDRESS)).toBeInTheDocument();
    expect(screen.getByText(STAY_SIGNED_IN)).toBeInTheDocument();
  });

  it("sends a code to the new address first and keeps the address unchanged", async () => {
    vi.mocked(changeEmailAction).mockResolvedValue({
      error: null,
      codeSent: true,
    });
    renderOpen();
    expect(screen.queryByLabelText("Current password")).toBeNull();
    expect(screen.queryByLabelText("6-digit code")).toBeNull();
    typeInto("New email address", NEW_EMAIL);
    submitChange();

    await waitFor(() => expect(submittedFields().get("email")).toBe(NEW_EMAIL));
    expect(submittedFields().get("email_code")).toBeNull();
    expect(await screen.findByLabelText("6-digit code")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "we sent a 6-digit code"
    );
  });

  it("sends the code back with the address to finish the change", async () => {
    vi.mocked(changeEmailAction)
      .mockResolvedValueOnce({ error: null, codeSent: true })
      .mockResolvedValueOnce({ error: null, codeSent: true });
    renderOpen();
    typeInto("New email address", NEW_EMAIL);
    submitChange();
    await screen.findByLabelText("6-digit code");
    typeInto("6-digit code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));

    await waitFor(() => expect(changeEmailAction).toHaveBeenCalledTimes(2));
    expect(submittedFields().get("email")).toBe(NEW_EMAIL);
    expect(submittedFields().get("email_code")).toBe("123456");
  });

  it("shows Confirm it's you inline, then sends the same step again", async () => {
    vi.mocked(changeEmailAction)
      .mockResolvedValueOnce({
        error: null,
        codeSent: false,
        confirm: "Confirm it's you first.",
      })
      .mockResolvedValueOnce({ error: null, codeSent: true });
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    renderOpen();
    typeInto("New email address", NEW_EMAIL);
    submitChange();

    expect(
      await screen.findByRole("region", { name: "Confirm it's you" })
    ).toHaveTextContent("Confirm it's you first.");
    typeInto("Account password", "old-password-123");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));

    await waitFor(() => expect(changeEmailAction).toHaveBeenCalledTimes(2));
    expect(submittedFields(0).get("email")).toBe(NEW_EMAIL);
    expect(submittedFields(1).get("email")).toBe(NEW_EMAIL);
    expect(await screen.findByLabelText("6-digit code")).toBeInTheDocument();
  });

  it("asks a code-only account for an emailed code, not a password", async () => {
    vi.mocked(changeEmailAction).mockResolvedValue({
      error: null,
      codeSent: false,
      confirm: "Confirm it's you first.",
    });
    renderOpen({ hasPassword: false });
    typeInto("New email address", NEW_EMAIL);
    submitChange();
    expect(
      await screen.findByRole("button", { name: "Email me a code" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Account password")).toBeNull();
  });

  it("shows a wrong-code refusal and keeps the code step open", async () => {
    vi.mocked(changeEmailAction)
      .mockResolvedValueOnce({ error: null, codeSent: true })
      .mockResolvedValueOnce({
        error: "That code is wrong or has expired. Request a new one.",
        codeSent: true,
      });
    renderOpen();
    typeInto("New email address", NEW_EMAIL);
    submitChange();
    await screen.findByLabelText("6-digit code");
    typeInto("6-digit code", "000000");
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "wrong or has expired"
    );
    expect(screen.getByLabelText("6-digit code")).toBeInTheDocument();
  });
});
