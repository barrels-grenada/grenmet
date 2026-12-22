// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmItsYouAction } from "@/app/delete-account/actions";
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
    vi.mocked(activateMfa).mockResolvedValue({
      enabled: true,
      recovery_codes: ["CODE-ONE", "CODE-TWO"],
    });
    render(<TwoStepSettings enabled={false} recoveryCodesRemaining={0} />);

    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    expect(
      await screen.findByText("QR for otpauth://totp/test")
    ).toBeInTheDocument();
    expect(screen.getByText("SETUP-KEY")).toBeInTheDocument();

    typeInto("6-digit code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(activateMfa).toHaveBeenCalledWith("123456", undefined)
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
    vi.mocked(activateMfa).mockResolvedValue({
      enabled: true,
      recovery_codes: ["CODE-ONE"],
    });
    render(<TwoStepSettings enabled={false} recoveryCodesRemaining={0} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    await screen.findByText("SETUP-KEY");

    typeInto("6-digit code", "123456");
    typeInto("Code we emailed you", "424242");
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(activateMfa).toHaveBeenCalledWith("123456", "424242")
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
    render(<TwoStepSettings enabled={false} recoveryCodesRemaining={0} />);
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
    render(<TwoStepSettings enabled recoveryCodesRemaining={8} />);
    expect(screen.getByText(EIGHT_LEFT)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(screen.queryByLabelText("Account password")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    await waitFor(() => expect(disableMfa).toHaveBeenCalledWith());
    expect(
      await screen.findByRole("button", { name: "Set up" })
    ).toBeInTheDocument();
  });

  it("asks Confirm it's you inline (password and app code), then turns it off", async () => {
    vi.mocked(disableMfa)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce(ok({ enabled: false }));
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(<TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />);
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
    render(<TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />);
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
    render(<TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />);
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

  it("lets a lost authenticator turn two-step off with password and recovery code", async () => {
    vi.mocked(disableMfaWithRecoveryCode).mockResolvedValue(
      ok({ enabled: false })
    );
    render(<TwoStepSettings enabled hasPassword recoveryCodesRemaining={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Lost your authenticator?" })
    );
    typeInto("Account password", "secret-password");
    typeInto("Recovery code", "RECOVERY-1");
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    await waitFor(() =>
      expect(disableMfaWithRecoveryCode).toHaveBeenCalledWith({
        password: "secret-password",
        emailCode: undefined,
        recoveryCode: "RECOVERY-1",
      })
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
      <TwoStepSettings enabled hasPassword={false} recoveryCodesRemaining={8} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Lost your authenticator?" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await waitFor(() => expect(sendDisableCodeAction).toHaveBeenCalled());
    typeInto("Emailed code", "123456");
    typeInto("Recovery code", "RECOVERY-1");
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off two-step verification" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That was not accepted."
    );
    expect(disableMfaWithRecoveryCode).toHaveBeenCalledWith({
      password: undefined,
      emailCode: "123456",
      recoveryCode: "RECOVERY-1",
    });
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("shows a refusal and keeps two-step on", async () => {
    vi.mocked(disableMfa).mockResolvedValue({
      status: "error",
      message: "That did not work. Try again in a moment.",
    });
    render(<TwoStepSettings enabled recoveryCodesRemaining={8} />);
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
    render(<TwoStepSettings enabled={false} recoveryCodesRemaining={0} />);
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
    />
  );
  expect(screen.getByRole("button", { name: "Set up" })).toBeDisabled();
});

it("explains the privileged access consequence of turning MFA off", () => {
  render(<TwoStepSettings enabled privileged recoveryCodesRemaining={8} />);
  expect(screen.getByText(PRIVILEGED_DISABLE_WARNING)).toBeInTheDocument();
});

describe("recovery codes (#3083)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates new codes with nothing typed on this page", async () => {
    vi.mocked(replaceRecoveryCodes).mockResolvedValue(
      ok({ codes: ["CODE-ONE", "CODE-TWO"] })
    );
    render(
      <TwoStepSettings enabled hasPassword={false} recoveryCodesRemaining={0} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create new codes" }));
    expect(await screen.findByText("CODE-ONE")).toBeInTheDocument();
    expect(replaceRecoveryCodes).toHaveBeenCalledWith();
  });

  it("asks a code-only account for an emailed code and its app code inline", async () => {
    vi.mocked(replaceRecoveryCodes)
      .mockResolvedValueOnce({ status: "confirm", message: "Confirm first." })
      .mockResolvedValueOnce(ok({ codes: ["CODE-ONE"] }));
    vi.mocked(confirmItsYouAction).mockResolvedValue({ ok: true });
    render(
      <TwoStepSettings enabled hasPassword={false} recoveryCodesRemaining={8} />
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
      <TwoStepSettings enabled hasPassword={false} recoveryCodesRemaining={8} />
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
