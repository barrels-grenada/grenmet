import {
  type NewsletterConfirm,
  newsletterConfirmedSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { primaryButtonClass, textLinkClass } from "@/components/form-styles";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import { readQueryParam } from "@/lib/return-to";
import { isAuthApiError } from "@/lib/session";

export const metadata: Metadata = {
  robots: { follow: false, index: false },
  title: "Barrels newsletter",
};
export const dynamic = "force-dynamic";

async function confirm(token: string): Promise<string | "invalid" | "failed"> {
  const body: NewsletterConfirm = { token };
  try {
    const result = await authApiFetch(
      getAuthConfig(),
      "/auth/newsletter/confirm",
      newsletterConfirmedSchema,
      { body, method: "POST" }
    );
    return result.email;
  } catch (error) {
    if (isAuthApiError(error) && error.status < 500) return "invalid";
    // Never the token or the address: only the failure.
    reportError(error, "auth-newsletter-confirm");
    return "failed";
  }
}

/**
 * Where the newsletter confirmation email lands (#3976). It only subscribes the
 * address: no session, no account, no Terms. Creating an account is the ordinary
 * front door (email, code), opened here with the address filled in.
 */
export default async function NewsletterConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = readQueryParam(params.token) ?? "";
  const result = token ? await confirm(token) : "invalid";

  if (result === "invalid" || result === "failed") {
    return (
      <AuthShell>
        <AuthHeading title="This link can't be used">
          {result === "failed"
            ? "We couldn't confirm your subscription just now. Try the link again in a moment."
            : "That link has been used or has expired. Subscribe again from the website."}
        </AuthHeading>
        <p className="text-sm">
          <a className={textLinkClass} href="/">
            Go to sign in
          </a>
        </p>
      </AuthShell>
    );
  }
  return (
    <AuthShell>
      <AuthHeading title="You're subscribed">
        You'll get the Barrels newsletter at {result}. You can stop it any time
        from the link in each email.
      </AuthHeading>
      <form action="/code" className="space-y-5" method="get">
        <input name="email" type="hidden" value={result} />
        <button className={primaryButtonClass} type="submit">
          Create your Barrels account
        </button>
      </form>
    </AuthShell>
  );
}
