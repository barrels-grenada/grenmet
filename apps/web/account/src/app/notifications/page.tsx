import type { NotificationPreferencePublic } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { textLinkClass } from "@/components/form-styles";
import { NotificationPreferencesPanel } from "@/components/notification-preferences/notification-preferences-panel";
import { ReauthNotice } from "@/components/reauth-notice";
import { SignInAgainForm } from "@/components/sign-in-again-form";
import { getMyNotificationPreferences } from "@/lib/notification-preferences-api";
import type { ReauthReturnPath } from "@/lib/reauth";
import { MFA_ENROLMENT_REQUIRED_CODE } from "@/lib/reauth";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Notification preferences" };
export const dynamic = "force-dynamic";

const RETURN_TO = "/notifications" satisfies ReauthReturnPath;

type Refusal = "refused" | "authenticator" | "enrol";

type Load =
  | { ok: true; preferences: NotificationPreferencePublic[] }
  | { ok: false; reason: Refusal | "failed" };

/**
 * A 403 is the privileged-MFA gate: staff with no authenticator set up
 * (`enrol`), or staff whose sign-in skipped the authenticator check
 * (`authenticator`). Any other 4xx is an ended or refused sign-in.
 */
function refusal(error: { status: number; detail: string }): Refusal {
  if (error.status !== 403) return "refused";
  return error.detail.includes(MFA_ENROLMENT_REQUIRED_CODE)
    ? "enrol"
    : "authenticator";
}

/**
 * The person's choices. A 4xx (an ended session, or staff without their
 * authenticator) is shown with a way forward and not reported; anything else
 * is reported.
 */
async function load(accessToken: string): Promise<Load> {
  try {
    return {
      ok: true,
      preferences: await getMyNotificationPreferences(accessToken),
    };
  } catch (error) {
    if (isAuthApiError(error) && error.status >= 400 && error.status < 500) {
      return { ok: false, reason: refusal(error) };
    }
    reportError(error, "account-notification-preferences");
    return { ok: false, reason: "failed" };
  }
}

const MESSAGES: Record<Refusal | "failed", string> = {
  authenticator:
    "Your notification preferences need a sign-in with your authenticator. Signing in again signs you out on every device first, then brings you back here.",
  enrol:
    "Your notification preferences need two-step verification. Set up your authenticator in Security, then sign in again with it.",
  failed:
    "Your notification preferences could not be loaded. Try again in a moment.",
  refused:
    "Your notification preferences could not be opened with this sign-in.",
};

/** What the person can do after a refusal; nothing after a server failure. */
function NextStep({
  account,
  reason,
}: {
  readonly account: string;
  readonly reason: Refusal | "failed";
}) {
  if (reason === "authenticator") {
    // /auth/start would reuse the auth.barrels.gd session, which lacks the
    // check, and loop back to this refusal (#2366).
    return (
      <SignInAgainForm
        account={account}
        label="Sign in again with your authenticator"
        returnTo={RETURN_TO}
      />
    );
  }
  if (reason === "enrol") {
    return (
      <Link className={textLinkClass} href="/security">
        Set up two-step verification
      </Link>
    );
  }
  if (reason === "refused") {
    return (
      <Link
        className={textLinkClass}
        href={`/auth/start?${new URLSearchParams({ returnTo: RETURN_TO })}`}
        prefetch={false}
      >
        Sign in again
      </Link>
    );
  }
  return null;
}

export default async function NotificationPreferencesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession(RETURN_TO);
  const { notice } = await searchParams;
  const result = await load(session.accessToken);
  return (
    <AccountPage
      current="home"
      description="Choose, for each notification, whether it appears under the bell in Barrels apps, in your email, or both. Changes save as soon as you switch them."
      title="Notification preferences"
    >
      <ReauthNotice value={notice} />
      {result.ok ? (
        <NotificationPreferencesPanel initialPreferences={result.preferences} />
      ) : (
        <div className="space-y-2 text-sm" role="alert">
          <p>{MESSAGES[result.reason]}</p>
          <NextStep account={session.userId} reason={result.reason} />
        </div>
      )}
      <p className="text-muted-foreground text-sm">
        Sign-in codes and messages about your account&apos;s security are not
        listed here: they are always sent.
      </p>
    </AccountPage>
  );
}
