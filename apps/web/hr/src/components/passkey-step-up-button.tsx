"use client";

import { PASSKEY_PENDING_KEY } from "@/lib/hr-passkey-step-up-shared";

/**
 * "Use your passkey" on the pay step-up. The server action starts the request and
 * leaves for the auth site; the click first notes the payroll page to come back to,
 * so the return redeems the request once and only if this browser sent it.
 */
export function PasskeyStepUpButton({
  action,
  returnPath,
}: {
  action: () => Promise<void>;
  returnPath: string;
}) {
  return (
    <form action={action}>
      <button
        className="hover:bg-muted min-h-11 rounded-md border px-3 py-1.5 text-sm"
        onClick={() =>
          window.sessionStorage.setItem(PASSKEY_PENDING_KEY, returnPath)
        }
        type="submit"
      >
        Use your passkey
      </button>
    </form>
  );
}
