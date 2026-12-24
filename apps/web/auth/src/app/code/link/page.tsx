import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { CodeField } from "@/components/code-field";
import { primaryButtonClass, textLinkClass } from "@/components/form-styles";
import { readQueryParam } from "@/lib/return-to";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";
import { linkSignInAction } from "./actions";

export const metadata: Metadata = {
  robots: { follow: false, index: false },
  title: "Continue signing in — Barrels",
};
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  failed: "We couldn't sign you in just now. Try again in a moment.",
  invalid:
    "That link has been used or has expired. Ask for a new code on the sign-in page.",
  "mfa-wrong": "That authenticator code was not accepted.",
};

/**
 * Landing page of the Continue link in a code email (#3976). Opening it changes
 * nothing; the button posts. Plain form: it works with scripts off. The token comes
 * from the address and goes only into the form; it is never logged or reported.
 */
export default async function CodeLinkPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = readQueryParam(params.token) ?? "";
  const error = readQueryParam(params.error);

  if (error === "other_device") {
    return (
      <AuthShell>
        <AuthHeading title="Open this on the device you started on">
          You asked for this sign-in on another device or browser. Go back to it
          and type the 6-digit code from the email, or tap Continue there. This
          link works only once.
        </AuthHeading>
        <p className="text-sm">
          <a className={textLinkClass} href={SIGN_IN_HREF}>
            Start again on this device
          </a>
        </p>
      </AuthShell>
    );
  }
  if (!token || error === "invalid") {
    return (
      <AuthShell>
        <AuthHeading title="This link can't be used">
          {MESSAGES.invalid}
        </AuthHeading>
        <p className="text-sm">
          <a className={textLinkClass} href="/code">
            Get a new code
          </a>
        </p>
      </AuthShell>
    );
  }
  const message = error ? MESSAGES[error] : undefined;
  return (
    <AuthShell>
      <AuthHeading title="Continue signing in">
        Tap Continue to finish signing in to your Barrels account.
      </AuthHeading>
      <form action={linkSignInAction} className="space-y-5">
        <input name="token" type="hidden" value={token} />
        {message ? (
          <p className="text-sm" role="alert">
            {message}
          </p>
        ) : null}
        {error === "mfa" || error === "mfa-wrong" ? (
          <CodeField
            allowRecovery
            autoFocus
            id="totp_code"
            label="Authenticator code"
            name="totp_code"
          />
        ) : null}
        <button className={primaryButtonClass} type="submit">
          Continue
        </button>
      </form>
    </AuthShell>
  );
}
