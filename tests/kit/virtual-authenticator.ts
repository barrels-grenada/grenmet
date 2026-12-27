import type { CDPSession, Page } from "@playwright/test";

/**
 * A software passkey device for Chromium (ADR-0082, #3096): the browser runs
 * the real WebAuthn ceremony against it, so no credential or secret is ever
 * committed. Chromium only; a journey that uses it belongs in the chromium
 * project.
 */
export interface VirtualAuthenticator {
  /**
   * Whether the person touches the device when it asks. True (the start) answers
   * every request at once, also the one a sign-in page makes for the autofill
   * list as it loads. Turn it off to load such a page without signing in by it.
   */
  answers: (enabled: boolean) => Promise<void>;
  /** The authenticator's stored credentials (one per passkey it made). */
  credentials: () => Promise<{ credentialId: string }[]>;
  /** Removes the authenticator and closes the session. Safe to call twice. */
  remove: () => Promise<void>;
}

export interface VirtualAuthenticatorOptions {
  /**
   * Whether the device reports the person as verified (Face ID, fingerprint,
   * screen lock). False makes a device that cannot verify: the API must refuse
   * what it signs. Default true.
   */
  userVerified?: boolean;
}

/** Adds a platform-style (CTAP2, internal) authenticator with resident keys. */
export async function addVirtualAuthenticator(
  page: Page,
  { userVerified = true }: VirtualAuthenticatorOptions = {}
): Promise<VirtualAuthenticator> {
  const client: CDPSession = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  const { authenticatorId } = await client.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: userVerified,
        automaticPresenceSimulation: true,
      },
    }
  );
  let removed = false;
  return {
    answers: async (enabled) => {
      await client.send("WebAuthn.setAutomaticPresenceSimulation", {
        authenticatorId,
        enabled,
      });
    },
    credentials: async () => {
      const { credentials } = await client.send("WebAuthn.getCredentials", {
        authenticatorId,
      });
      return credentials.map(({ credentialId }) => ({ credentialId }));
    },
    remove: async () => {
      if (removed) return;
      removed = true;
      await client.send("WebAuthn.removeVirtualAuthenticator", {
        authenticatorId,
      });
      await client.send("WebAuthn.disable");
      await client.detach();
    },
  };
}
