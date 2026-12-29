import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { noticeBoxClass } from "@/components/form-styles";
import { PasskeysSection } from "@/components/passkeys/passkeys-section";
import { ReauthNotice } from "@/components/reauth-notice";
import {
  SettingsRow,
  SettingsSection,
  StatusBadge,
} from "@/components/settings-rows";
import { SignInAgainForm } from "@/components/sign-in-again-form";
import { env } from "@/env";
import { authPageUrl } from "@/lib/auth-links";
import { ownOrigin } from "@/lib/passkeys";
import { getMyPasskeys } from "@/lib/passkeys-api";
import { reportError } from "@/lib/report-error";
import { requireSessionDetails } from "@/lib/session";
import { loadSecurity } from "./actions";
import { EmailChangeSettings } from "./email-change-settings";
import { TwoStepSettings } from "./two-step-settings";

const EMAIL_CHANGED_NOTICE = "email-changed";

export const metadata: Metadata = { title: "Security — Barrels" };
export const dynamic = "force-dynamic";

const outlineLink =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-3 font-medium text-foreground text-sm transition hover:bg-muted md:min-h-0 md:py-1.5";

type Security = Awaited<ReturnType<typeof loadSecurity>>;

function MfaGuidance({
  account,
  security,
}: {
  readonly account: string;
  readonly security: Security;
}) {
  return (
    <>
      {security.privileged_mfa_required && (
        <p className="text-muted-foreground text-sm">
          {security.privileged_mfa_enforced
            ? "Two-step verification is required for privileged staff tools."
            : "Prepare for privileged staff access: set up an authenticator and save your recovery codes."}{" "}
          {security.current_session_mfa_verified
            ? "This sign-in completed a two-step challenge."
            : "This sign-in has no two-step challenge. After setup, sign in again with your authenticator or recovery code."}
        </p>
      )}
      {security.privileged_mfa_required &&
      security.totp_enabled &&
      !security.current_session_mfa_verified ? (
        // Every session ends first: a plain /auth/start hand-off would reuse
        // the auth.barrels.gd session that skipped the check (#2366).
        <div className="space-y-2">
          <p className="text-muted-foreground text-sm">
            Signing in again signs you out on every device first, then brings
            you back here.
          </p>
          <SignInAgainForm
            account={account}
            label="Sign in again with your code"
            returnTo="/security"
          />
        </div>
      ) : null}
      {!security.authenticator_storage_ready && (
        <p className="text-destructive text-sm" role="alert">
          Authenticator setup is not available yet. The Barrels team needs to
          finish setting it up.
        </p>
      )}
    </>
  );
}

async function PasskeysArea({
  accessToken,
  account,
}: {
  readonly accessToken: string;
  readonly account: string;
}) {
  const passkeys = await getMyPasskeys(accessToken);
  // The `passkeys` flag is off (404): the section does not exist.
  if (passkeys.status === "off") return null;
  if (passkeys.status === "error") {
    reportError(passkeys.error, "account-passkeys");
    return (
      <SettingsSection title="Passkeys">
        <p className="text-destructive py-5 text-sm" role="alert">
          Passkeys could not be loaded. Refresh to try again.
        </p>
      </SettingsSection>
    );
  }
  const origin = ownOrigin(env.ACCOUNT_APP_URL);
  const addUrl = `${authPageUrl("/passkeys/new")}?${new URLSearchParams({
    returnTo: `${origin}/security`,
  })}`;
  return (
    <SettingsSection title="Passkeys">
      <PasskeysSection
        account={account}
        addUrl={addUrl}
        initial={passkeys.passkeys}
      />
    </SettingsSection>
  );
}

/** After an email change this device is still signed in: say what to do next. */
function EmailChangedNotice({
  value,
}: {
  readonly value: string | string[] | undefined;
}) {
  if (value !== EMAIL_CHANGED_NOTICE) return null;
  return (
    <div className={`${noticeBoxClass} max-w-md`} role="status">
      Your email was changed to the address you confirmed with the code. Your
      other devices were signed out.
    </div>
  );
}

export default async function SecurityPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSessionDetails("/security");
  const { notice } = await searchParams;
  const security = await loadSecurity().catch((error: unknown) => {
    reportError(error, "account-security");
    return null;
  });

  // Called, not rendered as <PasskeysArea />: it is async, and pages are tested by rendering their output.
  const passkeysArea = await PasskeysArea({
    accessToken: session.access_token,
    account: session.user.id,
  });

  return (
    <AccountPage
      current="security"
      description="Two-step verification and the ways you can sign in."
      securitySection="security"
      title="Security"
    >
      <ReauthNotice value={notice} />
      <EmailChangedNotice value={notice} />
      {security ? (
        <div className="space-y-10">
          <SettingsSection title="Two-step verification">
            <MfaGuidance account={session.user.id} security={security} />
            <TwoStepSettings
              enabled={security.totp_enabled}
              hasPassword={security.has_password}
              privileged={security.privileged_mfa_required}
              recoveryCodesRemaining={security.recovery_codes_remaining ?? 0}
              storageReady={security.authenticator_storage_ready ?? false}
            />
          </SettingsSection>

          {passkeysArea}

          <SettingsSection title="Sign-in methods">
            <SettingsRow
              action={
                security.email_verified ? null : (
                  <a
                    className={outlineLink}
                    href={authPageUrl("/verify-email")}
                  >
                    Verify
                  </a>
                )
              }
              description="Sign in with a one-time code sent to this address, or with your password."
              title="Email"
            >
              {security.email_verified ? (
                <StatusBadge tone="on">Verified</StatusBadge>
              ) : (
                <StatusBadge tone="off">Not verified</StatusBadge>
              )}
            </SettingsRow>
            <SettingsRow
              action={
                <Link className={outlineLink} href="/security/password">
                  {security.has_password ? "Change" : "Add a password"}
                </Link>
              }
              description={
                security.has_password
                  ? "Sign in with your email and this password."
                  : "Not set. Add one to sign in without a code."
              }
              title="Password"
            >
              {security.has_password ? (
                <StatusBadge tone="on">Set</StatusBadge>
              ) : (
                <StatusBadge tone="off">Not set</StatusBadge>
              )}
            </SettingsRow>
            <SettingsRow
              action={
                security.google_configured && !security.google_linked ? (
                  <a
                    className={outlineLink}
                    href={authPageUrl("/google/start")}
                  >
                    Connect
                  </a>
                ) : null
              }
              description={
                security.google_configured
                  ? "Sign in with the Google account that matches your email."
                  : "Google sign-in isn't available yet."
              }
              title="Google"
            >
              {security.google_linked ? (
                <StatusBadge tone="on">Connected</StatusBadge>
              ) : (
                <StatusBadge tone="off">Not connected</StatusBadge>
              )}
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title="Email address">
            <EmailChangeSettings
              currentEmail={session.user.email}
              hasPassword={security.has_password}
              twoStep={security.totp_enabled}
            />
          </SettingsSection>
        </div>
      ) : (
        <p className="text-destructive text-sm" role="alert">
          Security details could not be loaded. Refresh to try again.
        </p>
      )}
    </AccountPage>
  );
}
