import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { EmailCodeForm } from "@/components/EmailCodeForm";
import { PasskeySignIn } from "@/components/passkey-sign-in";
import { MoreWaysToSignIn } from "@/components/sign-in-options";
import {
  getRequestedAppName,
  getSafeReturnTo,
  readQueryParam,
} from "@/lib/return-to";
import { signInPath } from "@/lib/sign-in-links";

export const metadata: Metadata = { title: "Sign in with a code — Barrels" };
export const dynamic = "force-dynamic";

export default async function EmailCodePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const returnTo = getSafeReturnTo(readQueryParam(params.returnTo));
  const passwordHref = signInPath("/", {
    app: getRequestedAppName(readQueryParam(params.app), returnTo),
    ask: true,
    method: "password",
    returnTo,
  });
  return (
    <AuthShell columns>
      <EmailCodeForm
        email={readQueryParam(params.email) ?? undefined}
        intro={
          <AuthHeading title="Sign in with an email code">
            No password needed. We’ll email you a one-time code.
          </AuthHeading>
        }
        options={
          <MoreWaysToSignIn
            passkey={<PasskeySignIn returnTo={returnTo} />}
            passwordHref={passwordHref}
          />
        }
        passwordHref={passwordHref}
        returnTo={returnTo}
      />
    </AuthShell>
  );
}
