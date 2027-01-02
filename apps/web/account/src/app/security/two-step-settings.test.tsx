// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmItsYouAction } from "@/app/delete-account/actions";
import { ANN, onAnnsPage } from "@/test/on-page";
import {
  activateMfa,
  beginMfa,
  disableMfa,
  disableMfaWithRecoveryCode,
  replaceRecoveryCodes,
  sendDisableCodeAction,
} from "./actions";
import { TwoStepSettings } from "./two-step-settings";

vi.mock("./actions", () => ({
  activateMfa: vi.fn(),
  beginMfa: vi.fn(),
  disableMfa: vi.fn(),
  disableMfaWithRecoveryCode: vi.fn(),
  replaceRecoveryCodes: vi.fn(),
  sendDisableCodeAction: vi.fn(),
}));
vi.mock("@/app/delete-account/actions", () => ({
  confirmItsYouAction: vi.fn(),
  sendConfirmCodeAction: vi.fn(),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ok = <T,>(value: T) => ({ status: "ok" as const, value });
vi.mock("./qr-code", () => ({
  QrCode: ({ value }: { value: string }) => <p>QR for {value}</p>,
}));

const EIGHT_LEFT = /8 unused codes left/u;
const PRIVILEGED_DISABLE_WARNING = /Turning this off blocks those tools/u;
const SHOWN_ONCE_NOTICE = /only time we show them/u;

function typeInto(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("TwoStepSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("provides the layout API expected by one-time-code inputs in jsdom", () => {
    expect(document.elementFromPoint).toBeTypeOf("function");
    expect(document.elementFromPoint(0, 0)).toBeNull();
  });

  it("is one step: scan, one code, then the recovery codes", async () => {
    vi.mocked(beginMfa).mockResolvedValue(
      ok({
        secret: "SETUP-KEY",
        provisioning_uri: "otpauth://totp/test",
        email_code_required: false,
      })
    );
    vi.mocked(activateMfa).mockResolvedValue(
      ok({ recovery_codes: ["CODE-ONE", "CODE-TWO"] })
    );
    render(
      <TwoStepSettings enabled={false} recoveryCodesRemaining={0} />,
      onAnnsPage
    );

    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    expect(
      await screen.findByText("QR for otpauth://totp/test")
    ).toBeInTheDocument();
    expect(screen.getByText("SETUP-KEY")).toBeInTheDocument();

    expect(
      screen.getByLabelText("6-digit code").closest("form")
    ).toHaveAttribute("method", "post");
    typeInto("6-digit code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(activateMfa).toHaveBeenCalledWith("123456", undefined, ANN)
    );

    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(screen.getByText("CODE-TWO")).toBeInTheDocument();
    expect(screen.getByText(SHOWN_ONCE_NOTICE)).toBeInTheDocument();
    // No second code or password is asked for.
    expect(screen.queryByLabelText("Account password")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("New 6-digit code")).not.toBeInTheDocument();
    expect(replaceRecoveryCodes).not.toHaveBeenCalled();
    expect(screen.queryByText("SETUP-KEY")).not.toBeInTheDocument();
  });

  it("asks for the emailed code too when a staff account enrols", async () => {
    vi.mocked(beginMfa).mockResolvedValue(
      ok({
        secret: "SETUP-KEY",
        provisioning_uri: "otpauth://totp/test",
        email_code_required: true,
      })
    );
    vi.mocked(activateMfa).mockResolvedValue(
      ok({ recovery_codes: ["CODE-ONE"] })
    );
    render(
      <TwoStepSettings enabled={false} recoveryCodesRemaining={0} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    await screen.findByText("SETUP-KEY");

    typeInto("6-digit code", "123456");
    typeInto("Code we emailed you", "424242");
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(activateMfa).toHaveBeenCalledWith("123456", "424242", ANN)
    );
  });

  it("keeps the scan step open when the code is rejected", async () => {
    vi.mocked(beginMfa).mockResolvedValue(
      ok({
        secret: "SETUP-KEY",
        provisioning_uri: "otpauth://totp/test",
        email_code_required: false,
      })
    );
    vi.mocked(activateMfa).mockRejectedValue(new Error("bad"));
    render(
      <TwoStepSettings enabled={false} recoveryCodesRemaining={0} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    await screen.findByText("SETUP-KEY");
    typeInto("6-digit code", "000000");
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code was not accepted"
    );
    expect(screen.getByText("SETUP-KEY")).toBeInTheDocument();
  });

  it("turns two-step off with no password or code typed on this page", async () => {
    vi.mocked(disableMfa).mockResolvedValue(ok({ enabled: false }));
    render(<TwoStepSettings enabled recoveryCodesRemaining={8} />, onAnnsPage);
    expect(screen.getByText(EIGHT_LEFT)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(screen.queryByLabelText("Account password")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    await waitFor(() => expect(disableMfa).toHaveBeenCalledWith(ANN));
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
  });

  it("asks Confirm it's you inline (password and app code), then turns it off", async () => {
    vi.mocked(disableMfa)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce(ok({ enabled: false }));
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(
      <TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    expect(
      await screen.findByRole("region", { name: "Confirm it's you" })
    ).toHaveTextContent("Confirm first.");
    typeInto("Account password", "secret-password");
    typeInto("Authenticator code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await waitFor(() => expect(disableMfa).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
  });

  it.each([
    { name: "Turn off", confirm: "Turn off two-step verification" },
    { name: "Re-generate", confirm: "Create new codes" },
  ])(
    "$name: the Confirm it's you box is a form of its own",
    async ({ confirm, name }) => {
      const ask = { status: "confirm" as const, message: "Confirm it's you." };
      vi.mocked(disableMfa).mockResolvedValue(ask);
      vi.mocked(replaceRecoveryCodes).mockResolvedValue(ask);
      render(<TwoStepSettings enabled recoveryCodesRemaining={8} />);

      fireEvent.click(screen.getByRole("button", { name }));
      fireEvent.click(await screen.findByRole("button", { name: confirm }));
      const password = await screen.findByLabelText("Account password");

      // The box stands beside the dialog's form.
      expect(document.querySelector("form form")).toBeNull();
      expect(password.closest("form")).toHaveAttribute("method", "post");
    }
  );

  it("sends the change again only after Confirm it's you is accepted", async () => {
    let accept: (result: { ok: true }) => void = () => undefined;
    vi.mocked(disableMfa)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce(ok({ enabled: false }));
    vi.mocked(confirmItsYouAction).mockReturnValueOnce(
      new Promise((resolve) => {
        accept = resolve;
      })
    );
    render(
      <TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    await screen.findByRole("region", { name: "Confirm it's you" });
    typeInto("Account password", "secret-password");
    typeInto("Authenticator code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    await waitFor(() => expect(confirmItsYouAction).toHaveBeenCalledOnce());
    expect(disableMfa).toHaveBeenCalledOnce();
    accept({ ok: true });
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
    expect(disableMfa).toHaveBeenCalledTimes(2);
  });

  it("says so when the change fails after Confirm it's you", async () => {
    vi.mocked(disableMfa)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockRejectedValueOnce(new Error("offline"));
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(
      <TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    await screen.findByRole("region", { name: "Confirm it's you" });
    typeInto("Account password", "secret-password");
    typeInto("Authenticator code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That did not work. Try again in a moment."
    );
    expect(disableMfa).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("pairs the destructive button with its theme foreground on both turn-off forms", () => {
    render(<TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    const submit = () =>
      screen.getByRole("button", { name: "Turn off two-step verification" });
    expect(submit()).toHaveClass(
      "bg-destructive",
      "text-destructive-foreground"
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Lost your authenticator?" })
    );
    expect(submit()).toHaveClass(
      "bg-destructive",
      "text-destructive-foreground"
    );
  });

  it("lets a lost authenticator turn two-step off with password and recovery code", async () => {
    vi.mocked(disableMfaWithRecoveryCode).mockResolvedValue(
      ok({ enabled: false })
    );
    render(
      <TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Lost your authenticator?" })
    );
    typeInto("Account password", "secret-password");
    expect(
      screen.getByLabelText("Recovery code").closest("form")
    ).toHaveAttribute("method", "post");
    typeInto("Recovery code", "RECOVERY-1");
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    await waitFor(() =>
      expect(disableMfaWithRecoveryCode).toHaveBeenCalledWith(
        {
          password: "secret-password",
          emailCode: undefined,
          recoveryCode: "RECOVERY-1",
        },
        ANN
      )
    );
    expect(disableMfa).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
  });

  it("asks an email-code account for an emailed code with the recovery code", async () => {
    vi.mocked(sendDisableCodeAction).mockResolvedValue({
      error: null,
      codeSent: true,
    });
    vi.mocked(disableMfaWithRecoveryCode).mockResolvedValue({
      status: "error",
      message: "That was not accepted.",
    });
    render(
      <TwoStepSettings
        enabled
        hasPassword={false}
        recoveryCodesRemaining={8}
      />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Lost your authenticator?" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await waitFor(() =>
      expect(sendDisableCodeAction).toHaveBeenCalledWith(ANN)
    );
    typeInto("Emailed code", "123456");
    typeInto("Recovery code", "RECOVERY-1");
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That was not accepted."
    );
    expect(disableMfaWithRecoveryCode).toHaveBeenCalledWith(
      {
        password: undefined,
        emailCode: "123456",
        recoveryCode: "RECOVERY-1",
      },
      ANN
    );
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("shows a refusal and keeps two-step on", async () => {
    vi.mocked(disableMfa).mockResolvedValue({
      status: "error",
      message: "That did not work. Try again in a moment.",
    });
    render(<TwoStepSettings enabled recoveryCodesRemaining={8} />, onAnnsPage);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That did not work"
    );
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("asks Confirm it's you before an unconfirmed set-up, then scans", async () => {
    vi.mocked(beginMfa)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce(
        ok({
          secret: "SETUP-KEY",
          provisioning_uri: "otpauth://totp/test",
          email_code_required: false,
        })
      );
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(
      <TwoStepSettings enabled={false} recoveryCodesRemaining={0} />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    await screen.findByRole("region", { name: "Confirm it's you" });
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    typeInto("Account password", "secret-password");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(await screen.findByText("SETUP-KEY")).toBeInTheDocument();
  });
});

it("blocks new enrolment until secure storage is configured", () => {
  render(
    <TwoStepSettings
      enabled={false}
      privileged
      recoveryCodesRemaining={0}
      storageReady={false}
    />,
    onAnnsPage
  );
  expect(screen.getByRole("button", { name: "Set up" })).toBeDisabled();
});

it("explains the privileged access consequence of turning MFA off", () => {
  render(
    <TwoStepSettings enabled privileged recoveryCodesRemaining={8} />,
    onAnnsPage
  );
  expect(screen.getByText(PRIVILEGED_DISABLE_WARNING)).toBeInTheDocument();
});

const CONFIRM = { status: "confirm" as const, message: "Confirm first." };
const REFUSED = { status: "error" as const, message: "That did not work." };
const OLD_CODES_UNSURE = "Your old codes may no longer work.";
const TURN_OFF = "Turn off two-step verification";
const NEW_CODES = "Create new codes";

function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function confirmBox() {
  return screen.queryByRole("region", { name: "Confirm it's you" });
}

async function acceptBox() {
  await screen.findByRole("region", { name: "Confirm it's you" });
  typeInto("Account password", "secret-password");
  typeInto("Authenticator code", "123456");
  press("Confirm it's you");
}

function hold<T>() {
  let answer: (value: T) => void = () => undefined;
  const held = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { answer, held };
}

describe("one change at a time", () => {
  let leavePage: () => void = () => undefined;
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    leavePage = render(
      <TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />,
      onAnnsPage
    ).unmount;
  });

  it("a check that is accepted after the person left the page makes no codes", async () => {
    const { answer, held } = hold<{ ok: true }>();
    vi.mocked(confirmItsYouAction).mockReturnValueOnce(held);
    vi.mocked(replaceRecoveryCodes).mockResolvedValue(CONFIRM);
    press("Re-generate");
    press(NEW_CODES);
    await acceptBox();
    expect(confirmItsYouAction).toHaveBeenCalledOnce();
    leavePage();
    await act(async () => {
      answer({ ok: true });
      await held;
    });
    expect(replaceRecoveryCodes).toHaveBeenCalledOnce();
  });

  it.each([
    ["is refused", () => Promise.resolve(REFUSED)],
    ["fails", () => Promise.reject(new Error("offline"))],
  ])(
    "says on the page that new codes are unsure when the call %s after closing",
    async (_how, end) => {
      const { answer, held } = hold<null>();
      vi.mocked(replaceRecoveryCodes)
        .mockImplementationOnce(() => held.then(end))
        .mockResolvedValueOnce(ok({ codes: ["CODE-ONE"] }));
      press("Re-generate");
      press(NEW_CODES);
      press("Close");
      answer(null);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your old codes may no longer work."
      );
      press("Re-generate");
      press(NEW_CODES);
      expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
      press("I've saved my codes");
      await waitFor(() => expect(screen.queryByText("CODE-ONE")).toBeNull());
      expect(screen.queryByRole("alert")).toBeNull();
    }
  );

  it("a turn-off closed at Confirm it's you never runs from the codes dialog", async () => {
    vi.mocked(disableMfa).mockResolvedValue(CONFIRM);
    vi.mocked(replaceRecoveryCodes)
      .mockResolvedValueOnce(CONFIRM)
      .mockResolvedValueOnce(ok({ codes: ["CODE-ONE"] }));
    press("Turn off");
    press(TURN_OFF);
    await waitFor(() => expect(confirmBox()).toBeVisible());
    press("Close");
    press("Re-generate");
    expect(confirmBox()).toBeNull();
    press(NEW_CODES);
    await acceptBox();
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(disableMfa).toHaveBeenCalledOnce();
    expect(replaceRecoveryCodes).toHaveBeenCalledTimes(2);
  });

  it("new codes closed at Confirm it's you are never made from the turn-off dialog", async () => {
    vi.mocked(replaceRecoveryCodes).mockResolvedValue(CONFIRM);
    vi.mocked(disableMfa)
      .mockResolvedValueOnce(CONFIRM)
      .mockResolvedValueOnce(ok({ enabled: false }));
    press("Re-generate");
    press(NEW_CODES);
    await waitFor(() => expect(confirmBox()).toBeVisible());
    press("Close");
    press("Turn off");
    expect(confirmBox()).toBeNull();
    press(TURN_OFF);
    await acceptBox();
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
    expect(replaceRecoveryCodes).toHaveBeenCalledOnce();
    expect(disableMfa).toHaveBeenCalledTimes(2);
  });

  it("a request that is refused after its dialog closed asks nothing", async () => {
    const { answer, held } = hold<typeof CONFIRM>();
    vi.mocked(disableMfa).mockReturnValueOnce(held);
    press("Turn off");
    press(TURN_OFF);
    press("Close");
    press("Re-generate");
    answer(CONFIRM);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: NEW_CODES })).toBeEnabled()
    );
    expect(confirmBox()).toBeNull();
  });

  it("a failure after its dialog closed does not show in the other one", async () => {
    let fail: (error: Error) => void = () => undefined;
    vi.mocked(disableMfa).mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    press("Turn off");
    press(TURN_OFF);
    press("Close");
    press("Re-generate");
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    fail(new Error("offline"));
    expect(
      await screen.findByRole("button", { name: NEW_CODES })
    ).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    press("Close");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Reload this page and check."
    );
  });

  it.each([
    ["is refused", () => Promise.resolve(REFUSED)],
    ["fails", () => Promise.reject(new Error("offline"))],
  ])(
    "says in the dialog and then on the page that old codes are unsure when the call %s",
    async (_how, end) => {
      vi.mocked(replaceRecoveryCodes).mockImplementationOnce(end);
      press("Re-generate");
      press(NEW_CODES);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "That did not work"
      );
      expect(screen.getByRole("alert")).toHaveTextContent(OLD_CODES_UNSURE);
      press("Close");
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          "We could not confirm your new recovery codes."
        )
      );
      expect(screen.getByRole("alert")).toHaveTextContent(OLD_CODES_UNSURE);
    }
  );

  it("a check that is accepted after its dialog closed runs nothing", async () => {
    const { answer, held } = hold<{ ok: true }>();
    vi.mocked(confirmItsYouAction).mockReturnValueOnce(held);
    vi.mocked(disableMfa).mockResolvedValue(CONFIRM);
    vi.mocked(replaceRecoveryCodes).mockResolvedValue(CONFIRM);
    press("Turn off");
    press(TURN_OFF);
    await acceptBox();
    press("Close");
    press("Re-generate");
    press(NEW_CODES);
    await waitFor(() => expect(confirmBox()).toBeVisible());
    answer({ ok: true });
    await held;
    expect(confirmBox()).toBeVisible();
    expect(disableMfa).toHaveBeenCalledOnce();
    expect(replaceRecoveryCodes).toHaveBeenCalledOnce();
  });

  it("the turn-off with a recovery code leaves no box behind", async () => {
    vi.mocked(disableMfa).mockResolvedValue(CONFIRM);
    vi.mocked(disableMfaWithRecoveryCode).mockResolvedValue(
      ok({ enabled: false })
    );
    press("Turn off");
    press(TURN_OFF);
    await waitFor(() => expect(confirmBox()).toBeVisible());
    press("Lost your authenticator?");
    typeInto("Account password", "secret-password");
    typeInto("Recovery code", "RECOVERY-1");
    press(TURN_OFF);
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
    expect(confirmBox()).toBeNull();
    expect(disableMfa).toHaveBeenCalledOnce();
  });

  it("locks its button while the box is open and while the change runs", async () => {
    const { answer, held } = hold<{
      status: "ok";
      value: { codes: string[] };
    }>();
    vi.mocked(replaceRecoveryCodes)
      .mockResolvedValueOnce(CONFIRM)
      .mockReturnValueOnce(held);
    press("Re-generate");
    press(NEW_CODES);
    await waitFor(() => expect(confirmBox()).toHaveFocus());
    expect(screen.getByRole("button", { name: NEW_CODES })).toBeDisabled();
    await acceptBox();
    expect(
      await screen.findByRole("button", { name: "Working…" })
    ).toBeDisabled();
    answer(ok({ codes: ["CODE-ONE"] }));
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(replaceRecoveryCodes).toHaveBeenCalledTimes(2);
  });

  it("offers new codes that arrive after the dialog was closed, and leaves another form alone", async () => {
    const { answer, held } = hold<{
      status: "ok";
      value: { codes: string[] };
    }>();
    vi.mocked(replaceRecoveryCodes).mockReturnValueOnce(held);
    press("Re-generate");
    press(NEW_CODES);
    press("Close");
    press("Turn off");
    press("Lost your authenticator?");
    typeInto("Recovery code", "RECOVERY-1");
    await act(async () => {
      answer(ok({ codes: ["CODE-ONE"] }));
      await held;
    });
    expect(screen.getByLabelText("Recovery code")).toHaveValue("RECOVERY-1");
    expect(screen.queryByText("CODE-ONE")).toBeNull();
    press("Close");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your old codes no longer work. Open and save the new ones before you leave or reload this page."
    );
    expect(screen.queryByText("CODE-ONE")).toBeNull();
    press("Show new codes");
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    press("I've saved my codes");
    expect(
      await screen.findByRole("button", { name: "Re-generate" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("makes one set of codes when the same dialog is reopened before the answer", async () => {
    const { answer, held } = hold<{
      status: "ok";
      value: { codes: string[] };
    }>();
    vi.mocked(replaceRecoveryCodes).mockReturnValueOnce(held);
    press("Re-generate");
    press(NEW_CODES);
    press("Close");
    press("Re-generate");
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    answer(ok({ codes: ["CODE-ONE"] }));
    expect(
      await screen.findByRole("button", { name: "Show new codes" })
    ).toBeEnabled();
    expect(screen.queryByText("CODE-ONE")).toBeNull();
    expect(screen.queryByRole("button", { name: NEW_CODES })).toBeNull();
    press("Close");
    press("Show new codes");
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(replaceRecoveryCodes).toHaveBeenCalledOnce();
  });

  it("locks waiting codes while another change runs", async () => {
    const codes = hold<{ status: "ok"; value: { codes: string[] } }>();
    const off = hold<typeof REFUSED>();
    vi.mocked(replaceRecoveryCodes).mockReturnValueOnce(codes.held);
    vi.mocked(disableMfa).mockReturnValueOnce(off.held);
    press("Re-generate");
    press(NEW_CODES);
    press("Close");
    codes.answer(ok({ codes: ["CODE-ONE"] }));
    await screen.findByRole("button", { name: "Show new codes" });
    press("Turn off");
    press(TURN_OFF);
    press("Close");
    expect(
      await screen.findByRole("button", { name: "Show new codes" })
    ).toBeDisabled();
    off.answer(REFUSED);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Show new codes" })
      ).toBeEnabled()
    );
  });

  it("keeps the doubt about a turn-off when a lost answer is followed by a refusal", async () => {
    vi.mocked(disableMfa)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(REFUSED);
    press("Turn off");
    press(TURN_OFF);
    await screen.findByRole("alert");
    press(TURN_OFF);
    await waitFor(() => expect(disableMfa).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: TURN_OFF })).toBeEnabled()
    );
    press("Close");
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Reload this page and check."
      )
    );
  });

  it("stays open while the turn-off with a recovery code runs", async () => {
    const { answer, held } = hold<typeof REFUSED>();
    vi.mocked(disableMfaWithRecoveryCode).mockReturnValueOnce(held);
    press("Turn off");
    press("Lost your authenticator?");
    typeInto("Account password", "secret-password");
    typeInto("Recovery code", "RECOVERY-1");
    press(TURN_OFF);
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(screen.getByLabelText("Recovery code"), {
      key: "Escape",
    });
    expect(screen.getByLabelText("Recovery code")).toHaveValue("RECOVERY-1");
    answer(REFUSED);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That did not work"
    );
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
  });
});

it("says so when the code for a lost authenticator cannot be sent", async () => {
  vi.mocked(sendDisableCodeAction).mockRejectedValueOnce(new Error("offline"));
  render(
    <TwoStepSettings enabled hasPassword={false} recoveryCodesRemaining={8} />,
    onAnnsPage
  );
  press("Turn off");
  press("Lost your authenticator?");
  press("Email me a code");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unable to send a code. Try again."
  );
});

describe("recovery codes (#3083)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates new codes with nothing typed on this page", async () => {
    vi.mocked(replaceRecoveryCodes).mockResolvedValue(
      ok({ codes: ["CODE-ONE", "CODE-TWO"] })
    );
    render(
      <TwoStepSettings
        enabled
        hasPassword={false}
        recoveryCodesRemaining={0}
      />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create new codes" }));
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(replaceRecoveryCodes).toHaveBeenCalledWith(ANN);
  });

  it("asks a code-only account for an emailed code and its app code inline", async () => {
    vi.mocked(replaceRecoveryCodes)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce(ok({ codes: ["CODE-ONE"] }));
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(
      <TwoStepSettings
        enabled
        hasPassword={false}
        recoveryCodesRemaining={8}
      />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Re-generate" }));
    fireEvent.click(screen.getByRole("button", { name: "Create new codes" }));
    await screen.findByRole("region", { name: "Confirm it's you" });
    expect(screen.queryByLabelText("Account password")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Email me a code" })
    ).toBeInTheDocument();
    typeInto("Code we emailed you", "246810");
    typeInto("Authenticator code", "654321");
    fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
  });

  it("keeps the codes until they are confirmed saved, then drops them", async () => {
    vi.mocked(replaceRecoveryCodes).mockResolvedValue(
      ok({ codes: ["CODE-ONE"] })
    );
    render(
      <TwoStepSettings
        enabled
        hasPassword={false}
        recoveryCodesRemaining={8}
      />,
      onAnnsPage
    );
    fireEvent.click(screen.getByRole("button", { name: "Re-generate" }));
    fireEvent.click(screen.getByRole("button", { name: "Create new codes" }));
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(screen.getByText(SHOWN_ONCE_NOTICE)).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.getByText("CODE-ONE")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "I've saved my codes" })
    );
    await waitFor(() =>
      expect(screen.queryByText("CODE-ONE")).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole("button", { name: "Re-generate" }));
    expect(screen.queryByText("CODE-ONE")).not.toBeInTheDocument();
  });
});

it("leaves no doubt about the old codes when the page was of another account", async () => {
  const message = "Nothing was changed: another account is signed in now.";
  vi.mocked(replaceRecoveryCodes).mockResolvedValue({
    status: "error",
    message,
    unchanged: true,
  });
  render(<TwoStepSettings enabled recoveryCodesRemaining={8} />, onAnnsPage);
  fireEvent.click(screen.getByRole("button", { name: "Re-generate" }));
  fireEvent.click(screen.getByRole("button", { name: "Create new codes" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(message);
});

it("keeps the setup open with the reason when the page was of another account", async () => {
  vi.mocked(beginMfa).mockResolvedValue(
    ok({ secret: "KEY", provisioning_uri: "otpauth://totp/test" }) as never
  );
  vi.mocked(activateMfa).mockResolvedValue({
    status: "error",
    message: "Nothing was changed.",
    unchanged: true,
  });
  render(
    <TwoStepSettings enabled={false} recoveryCodesRemaining={0} />,
    onAnnsPage
  );
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByText("KEY");
  typeInto("6-digit code", "123456");
  fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Nothing was changed."
  );
});

it("says nothing about the old codes when that refusal comes after the dialog was closed", async () => {
  let answer: (result: never) => void = () => undefined;
  vi.mocked(replaceRecoveryCodes).mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  render(<TwoStepSettings enabled recoveryCodesRemaining={8} />, onAnnsPage);
  fireEvent.click(screen.getByRole("button", { name: "Re-generate" }));
  fireEvent.click(screen.getByRole("button", { name: "Create new codes" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  answer({
    status: "error",
    message: "Nothing was changed.",
    unchanged: true,
  } as never);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Re-generate" })).toBeEnabled()
  );
  await Promise.resolve();
  expect(screen.queryByRole("alert")).toBeNull();
});
