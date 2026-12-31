// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  beginPasskeySignIn: vi.fn(),
  finishPasskeySignIn: vi.fn(),
}));
vi.mock("@/app/passkeys/actions", () => actions);

const webauthn = vi.hoisted(() => ({
  browserSupportsWebAuthn: vi.fn(),
  browserSupportsWebAuthnAutofill: vi.fn(),
  startAuthentication: vi.fn(),
}));
vi.mock("@simplewebauthn/browser", () => webauthn);

const captureClientException = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client-error-monitor", () => ({ captureClientException }));

import {
  PASSKEY_CODE_NEEDED,
  PASSKEY_SIGN_IN_FAILED,
} from "@/lib/passkey-types";
import { PasskeySignIn } from "./passkey-sign-in";

const OPTIONS = { challenge: "abc", rpId: "barrels.gd" };
const CREDENTIAL = {
  id: "cred",
  rawId: "cred",
  response: {},
  type: "public-key",
};
const CODE_LABEL = /authenticator or recovery code/iu;
const BUTTON = { name: "Sign in with a passkey" };

/** Conditional UI stays pending until someone picks a passkey, as in a browser. */
const NEVER = new Promise<never>(() => undefined);

function supportedBrowser({ autofill }: { autofill: boolean }) {
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
  webauthn.browserSupportsWebAuthnAutofill.mockResolvedValue(autofill);
  actions.beginPasskeySignIn.mockResolvedValue({
    ok: true,
    options: OPTIONS,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  webauthn.startAuthentication.mockImplementation(
    (args: { useBrowserAutofill?: boolean }) =>
      args.useBrowserAutofill ? NEVER : Promise.resolve(CREDENTIAL)
  );
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("PasskeySignIn", () => {
  it("shows nothing and makes no request on a browser without passkeys", async () => {
    webauthn.browserSupportsWebAuthn.mockReturnValue(false);
    const { container } = render(<PasskeySignIn returnTo={null} />);
    await waitFor(() =>
      expect(webauthn.browserSupportsWebAuthn).toHaveBeenCalled()
    );
    expect(container).toBeEmptyDOMElement();
    expect(actions.beginPasskeySignIn).not.toHaveBeenCalled();
  });

  it("shows nothing when the passkeys flag is off for this environment", async () => {
    supportedBrowser({ autofill: false });
    actions.beginPasskeySignIn.mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const { container } = render(<PasskeySignIn returnTo={null} />);
    await waitFor(() =>
      expect(actions.beginPasskeySignIn).toHaveBeenCalledTimes(1)
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("offers the button on a supported browser, and signs in with it", async () => {
    supportedBrowser({ autofill: false });
    actions.finishPasskeySignIn.mockResolvedValue({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    render(<PasskeySignIn returnTo="/continue?app=events" />);

    fireEvent.click(await screen.findByRole("button", BUTTON));

    await waitFor(() =>
      expect(actions.finishPasskeySignIn).toHaveBeenCalledWith(CREDENTIAL, {
        askWhenSignedIn: false,
        returnTo: "/continue?app=events",
        totpCode: "",
      })
    );
    expect(webauthn.startAuthentication).toHaveBeenCalledWith({
      optionsJSON: OPTIONS,
    });
  });

  it("tells both steps when the page would send a signed-in visitor on", async () => {
    supportedBrowser({ autofill: false });
    actions.finishPasskeySignIn.mockResolvedValue({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    render(<PasskeySignIn askWhenSignedIn returnTo="/" />);
    fireEvent.click(await screen.findByRole("button", BUTTON));

    await waitFor(() =>
      expect(actions.finishPasskeySignIn).toHaveBeenCalledWith(CREDENTIAL, {
        askWhenSignedIn: true,
        returnTo: "/",
        totpCode: "",
      })
    );
    expect(actions.beginPasskeySignIn).toHaveBeenLastCalledWith({
      askWhenSignedIn: true,
      returnTo: "/",
    });
  });

  it("asks for the authenticator code, then sends it with a fresh ceremony", async () => {
    supportedBrowser({ autofill: false });
    actions.finishPasskeySignIn.mockResolvedValueOnce({
      ok: false,
      error: PASSKEY_CODE_NEEDED,
      needsCode: true,
    });
    actions.finishPasskeySignIn.mockResolvedValue({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    render(<PasskeySignIn returnTo={null} />);
    expect(screen.queryByLabelText(CODE_LABEL)).toBeNull();

    fireEvent.click(await screen.findByRole("button", BUTTON));
    const field = await screen.findByLabelText(CODE_LABEL);
    fireEvent.change(field, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", BUTTON));

    await waitFor(() =>
      expect(actions.finishPasskeySignIn).toHaveBeenLastCalledWith(CREDENTIAL, {
        askWhenSignedIn: false,
        returnTo: null,
        totpCode: "123456",
      })
    );
    // Each try is a fresh ceremony: the first one was spent by the refusal.
    expect(actions.beginPasskeySignIn).toHaveBeenCalledTimes(3);
  });

  it("starts the email-box autofill once, when the browser supports it", async () => {
    supportedBrowser({ autofill: true });
    render(<PasskeySignIn returnTo={null} />);

    await screen.findByRole("button", BUTTON);
    await waitFor(() =>
      expect(webauthn.startAuthentication).toHaveBeenCalledWith({
        optionsJSON: OPTIONS,
        useBrowserAutofill: true,
      })
    );
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
  });

  it("drops the autofill ceremony when the button starts its own (#3360)", async () => {
    supportedBrowser({ autofill: true });
    const conditionalCredential = { ...CREDENTIAL, id: "conditional" };
    let resolveConditional: (value: unknown) => void = () => undefined;
    webauthn.startAuthentication.mockImplementation(
      (args: { useBrowserAutofill?: boolean }) =>
        args.useBrowserAutofill
          ? new Promise((resolve) => {
              resolveConditional = resolve;
            })
          : Promise.resolve(CREDENTIAL)
    );
    actions.finishPasskeySignIn.mockResolvedValue({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    render(<PasskeySignIn returnTo={null} />);
    await waitFor(() =>
      expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1)
    );

    fireEvent.click(await screen.findByRole("button", BUTTON));
    await waitFor(() =>
      expect(actions.finishPasskeySignIn).toHaveBeenCalledTimes(1)
    );
    // The older ceremony now answers: its token was replaced, so it must not
    // be sent.
    resolveConditional(conditionalCredential);
    await waitFor(() =>
      expect(screen.getByRole("button", BUTTON)).not.toBeDisabled()
    );
    expect(actions.finishPasskeySignIn).toHaveBeenCalledTimes(1);
    expect(actions.finishPasskeySignIn).toHaveBeenCalledWith(CREDENTIAL, {
      askWhenSignedIn: false,
      returnTo: null,
      totpCode: "",
    });
  });

  it("stays quiet when the browser refuses the autofill offer nobody asked for", async () => {
    supportedBrowser({ autofill: true });
    webauthn.startAuthentication.mockRejectedValue(
      Object.assign(new Error("not here"), { name: "NotSupportedError" })
    );
    render(<PasskeySignIn returnTo={null} />);
    await screen.findByRole("button", BUTTON);
    await waitFor(() =>
      expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1)
    );
    await act(async () => undefined);

    expect(screen.queryByRole("status")).toBeNull();
    expect(captureClientException).not.toHaveBeenCalled();
  });

  it("says so when the browser refuses the ceremony of the button", async () => {
    supportedBrowser({ autofill: false });
    webauthn.startAuthentication.mockRejectedValue(
      Object.assign(new Error("not here"), { name: "NotSupportedError" })
    );
    render(<PasskeySignIn returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", BUTTON));

    expect(await screen.findByRole("status")).toHaveTextContent(
      PASSKEY_SIGN_IN_FAILED
    );
  });

  it("ends quietly when the person cancels the passkey sheet", async () => {
    supportedBrowser({ autofill: false });
    webauthn.startAuthentication.mockRejectedValue(
      Object.assign(new Error("cancelled"), { name: "NotAllowedError" })
    );
    render(<PasskeySignIn returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", BUTTON));

    await waitFor(() =>
      expect(screen.getByRole("button", BUTTON)).not.toBeDisabled()
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(actions.finishPasskeySignIn).not.toHaveBeenCalled();
    expect(captureClientException).not.toHaveBeenCalled();
  });

  it("falls back to the email code in plain words when the sign-in fails", async () => {
    supportedBrowser({ autofill: false });
    actions.finishPasskeySignIn.mockResolvedValue({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    render(<PasskeySignIn returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", BUTTON));

    expect(
      await screen.findByText(
        "We couldn’t sign you in with a passkey. Use an email code instead."
      )
    ).toBeInTheDocument();
  });

  it("opens a closed 'More ways to sign in' when the email box started a passkey that needs an answer", async () => {
    supportedBrowser({ autofill: true });
    webauthn.startAuthentication.mockResolvedValue(CREDENTIAL);
    actions.finishPasskeySignIn.mockResolvedValue({
      ok: false,
      error: PASSKEY_CODE_NEEDED,
      needsCode: true,
    });
    const { container } = render(
      <details>
        <summary>More ways to sign in</summary>
        <PasskeySignIn returnTo={null} />
      </details>
    );
    await screen.findByLabelText(CODE_LABEL);
    // The box is drawn before the effect that opens the list has run.
    await waitFor(() =>
      expect(container.querySelector("details")).toHaveAttribute("open")
    );
  });

  it("reports an unexpected browser error and still shows the fallback", async () => {
    supportedBrowser({ autofill: false });
    const broken = new Error("browser broke");
    webauthn.startAuthentication.mockRejectedValue(broken);
    render(<PasskeySignIn returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", BUTTON));

    expect(await screen.findByRole("status")).toHaveTextContent(
      PASSKEY_SIGN_IN_FAILED
    );
    expect(captureClientException).toHaveBeenCalledWith(broken);
  });
});
