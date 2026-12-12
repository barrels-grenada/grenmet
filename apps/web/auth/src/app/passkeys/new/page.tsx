import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { PasskeyUpgradePrompt } from "@/components/passkey-upgrade-prompt";
import { passkeyAvailableForSession } from "@/lib/passkey-offer";
import { getSafeReturnTo, readQueryParam } from "@/lib/return-to";
import { readSessionCookie } from "@/lib/session";
import { signInPath } from "@/lib/sign-in-links";

export const metadata: Metadata = { title: "Add a passkey — Barrels" };
export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Add a passkey (ADR-0082). Reached once after an emailed-code sign-in, and
 * from the account site's "Add a passkey" link. Signed out, the visitor signs
 * in first and comes back here.
 */
export default async function AddPasskeyPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const returnTo = getSafeReturnTo(readQueryParam(params.returnTo));

  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    redirect(
      signInPath("/", {
        returnTo: signInPath("/passkeys/new", { returnTo }),
      })
    );
  }

  // Flag off or not in the pilot: go on rather than show a prompt that cannot work.
  if (!(await passkeyAvailableForSession(sessionToken))) {
    redirect(returnTo ?? "/");
  }

  return (
    <AuthShell>
      <AuthHeading title="Sign in faster next time">
        Add a passkey to this account.
      </AuthHeading>
      <PasskeyUpgradePrompt returnTo={returnTo} />
    </AuthShell>
  );
}
