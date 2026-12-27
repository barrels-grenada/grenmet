// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Route } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

const actions = vi.hoisted(() => ({
  beginPasskeyRegistration: vi.fn(),
  finishPasskeyRegistration: vi.fn(),
  dismissPasskeyPrompt: vi.fn(),
}));
vi.mock("@/app/passkeys/actions", () => actions);

const webauthn = vi.hoisted(() => ({
  browserSupportsWebAuthn: vi.fn(),
  platformAuthenticatorIsAvailable: vi.fn(),
  startRegistration: vi.fn(),
}));
vi.mock("@simplewebauthn/browser", () => webauthn);

const captureClientException = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client-error-monitor", () => ({ captureClientException }));

import { PASSKEY_ADD_FAILED, PASSKEY_UNAVAILABLE } from "@/lib/passkey-types";
import { PasskeyUpgradePrompt } from "./passkey-upgrade-prompt";

const OPTIONS = { challenge: "abc", user: { id: "u" } };
const ATTESTATION = { id: "cred", response: {}, type: "public-key" };
const ADD = { name: "Use Face ID or fingerprint" };

function platformDevice() {
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
  webauthn.platformAuthenticatorIsAvailable.mockResolvedValue(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.beginPasskeyRegistration.mockResolvedValue({
    ok: true,
    options: OPTIONS,
  });
  webauthn.startRegistration.mockResolvedValue(ATTESTATION);
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("PasskeyUpgradePrompt", () => {
  it("sends a device without a platform passkey straight on, with no prompt", async () => {
    webauthn.browserSupportsWebAuthn.mockReturnValue(true);
    webauthn.platformAuthenticatorIsAvailable.mockResolvedValue(false);
    const { container } = render(
      <PasskeyUpgradePrompt
        account="ann"
        returnTo={"/continue?app=events" as Route}
      />
    );
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/continue?app=events")
    );
    expect(container).toBeEmptyDOMElement();
    expect(actions.beginPasskeyRegistration).not.toHaveBeenCalled();
  });

  it("goes to the account home when there is no returnTo and no passkeys", async () => {
    webauthn.browserSupportsWebAuthn.mockReturnValue(false);
    render(<PasskeyUpgradePrompt account="ann" returnTo={null} />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("offers the passkey and a Not now that keeps returnTo", async () => {
    platformDevice();
    render(
      <PasskeyUpgradePrompt
        account="ann"
        returnTo={"/continue?app=events" as Route}
      />
    );

    expect(await screen.findByRole("button", ADD)).toBeInTheDocument();
    const notNow = screen.getByRole("button", { name: "Not now" });
    const form = notNow.closest("form");
    expect(form?.querySelector('input[name="returnTo"]')).toHaveValue(
      "/continue?app=events"
    );
    expect(replace).not.toHaveBeenCalled();
  });

  it("adds the passkey and goes on when no recovery codes come back", async () => {
    platformDevice();
    actions.finishPasskeyRegistration.mockResolvedValue({
      ok: true,
      recoveryCodes: [],
    });
    render(
      <PasskeyUpgradePrompt account="ann" returnTo={"/continue" as Route} />
    );

    fireEvent.click(await screen.findByRole("button", ADD));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/continue"));
    expect(actions.finishPasskeyRegistration).toHaveBeenCalledWith(
      ATTESTATION,
      "ann"
    );
  });

  it("shows recovery codes once and goes on only when the person is done", async () => {
    platformDevice();
    actions.finishPasskeyRegistration.mockResolvedValue({
      ok: true,
      recoveryCodes: ["AAAA-1111", "BBBB-2222"],
    });
    render(<PasskeyUpgradePrompt account="ann" returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", ADD));

    expect(await screen.findByText("AAAA-1111")).toBeInTheDocument();
    expect(screen.getByText("BBBB-2222")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "I have saved them" }));
    await waitFor(() =>
      expect(actions.dismissPasskeyPrompt).toHaveBeenCalledTimes(1)
    );
    const sent = actions.dismissPasskeyPrompt.mock.calls[0]?.[0] as FormData;
    expect(sent.get("account")).toBe("ann");
    expect(sent.get("returnTo")).toBe("/");
  });

  it("says plainly when the passkey could not be added, and stays on the page", async () => {
    platformDevice();
    actions.finishPasskeyRegistration.mockResolvedValue({
      ok: false,
      error: PASSKEY_ADD_FAILED,
    });
    render(<PasskeyUpgradePrompt account="ann" returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", ADD));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      PASSKEY_ADD_FAILED
    );
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Not now" })).toBeInTheDocument();
  });

  it("explains that passkeys are unavailable when the flag is off", async () => {
    platformDevice();
    actions.beginPasskeyRegistration.mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(<PasskeyUpgradePrompt account="ann" returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", ADD));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      PASSKEY_UNAVAILABLE
    );
    expect(webauthn.startRegistration).not.toHaveBeenCalled();
  });

  it.each(["begin", "finish"] as const)(
    "asks who is signing in when another account is signed in at %s",
    async (step) => {
      platformDevice();
      actions.beginPasskeyRegistration.mockResolvedValue(
        step === "begin"
          ? { ok: false, reason: "other-account" }
          : { ok: true, options: OPTIONS }
      );
      actions.finishPasskeyRegistration.mockResolvedValue({
        ok: false,
        error: PASSKEY_ADD_FAILED,
        otherAccount: true,
      });
      render(
        <PasskeyUpgradePrompt
          account="ann"
          returnTo={"/continue?app=events" as Route}
        />
      );

      fireEvent.click(await screen.findByRole("button", ADD));

      // The question, then this prompt again for the person who answered.
      await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
      const url = new URL(replace.mock.calls[0]?.[0], "https://auth.test");
      expect(url.searchParams.get("ask")).toBe("1");
      expect(url.searchParams.get("returnTo")).toBe(
        `/passkeys/new?returnTo=${encodeURIComponent("/continue?app=events")}`
      );
      expect(actions.beginPasskeyRegistration).toHaveBeenCalledWith("ann");
      expect(webauthn.startRegistration).toHaveBeenCalledTimes(
        step === "begin" ? 0 : 1
      );
      expect(screen.queryByRole("alert")).toBeNull();
    }
  );

  it("ends quietly when the person cancels the sheet", async () => {
    platformDevice();
    webauthn.startRegistration.mockRejectedValue(
      Object.assign(new Error("cancelled"), { name: "NotAllowedError" })
    );
    render(<PasskeyUpgradePrompt account="ann" returnTo={null} />);

    fireEvent.click(await screen.findByRole("button", ADD));

    await waitFor(() =>
      expect(screen.getByRole("button", ADD)).not.toBeDisabled()
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(captureClientException).not.toHaveBeenCalled();
  });
});
