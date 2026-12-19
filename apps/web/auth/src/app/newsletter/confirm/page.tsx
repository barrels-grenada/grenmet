import type { NewsletterConfirm } from "@barrelsgd/api-client";
import { newsletterConfirmedSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { primaryButtonClass, textLinkClass } from "@/components/form-styles";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import { readQueryParam } from "@/lib/return-to";
import { isAuthApiError } from "@/lib/session";
import { confirmNewsletterAction } from "./actions";

export const metadata: Metadata = {
  robots: { follow: false, index: false },
  title: "Confirm your newsletter subscription — Barrels",
};
export const dynamic = "force-dynamic";

/** Which address the link is for. Read-only: opening the page subscribes nobody. */
async function lookUp(token: string): Promise<string | "invalid" | "failed"> {
  const body: NewsletterConfirm = { token };
  try {
    const result = await authApiFetch(
      getAuthConfig(),
      "/auth/newsletter/confirm/preview",
      newsletterConfirmedSchema,
      { body, method: "POST" }
    );
    return result.email;
  } catch (error) {
    if (isAuthApiError(error) && error.status < 500) return "invalid";
    reportError(error, "auth-newsletter-preview");
    return "failed";
  }
}

/**
 * Where the newsletter confirmation email lands (#3976). Opening it only shows the
 * address and a button (mail scanners open links); the button subscribes. No
 * session, no account, no Terms.
 */
export default async function NewsletterConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = readQueryParam(params.token) ?? "";
  const result = token ? await lookUp(token) : "invalid";

  if (result === "invalid" || result === "failed") {
    return (
      <AuthShell>
        <AuthHeading title="This link can't be used">
          {result === "failed"
            ? "We couldn't check this link just now. Try it again in a moment."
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
      <AuthHeading title="Confirm your subscription">
        Get the Barrels newsletter at {result}. You can stop it any time from
        the link in each email.
      </AuthHeading>
      <form action={confirmNewsletterAction} className="space-y-5">
        <input name="token" type="hidden" value={token} />
        {readQueryParam(params.error) === "failed" ? (
          <p className="text-sm" role="alert">
            We couldn't confirm just now. Try again in a moment.
          </p>
        ) : null}
        <button className={primaryButtonClass} type="submit">
          Confirm subscription
        </button>
      </form>
    </AuthShell>
  );
}
