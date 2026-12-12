import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { describePasswordAge } from "@/lib/security-format";
import { requireSessionDetails } from "@/lib/session";
import { loadSecurity } from "../actions";
import { AddPasswordForm } from "./add-password-form";
import { ChangePasswordForm } from "./change-password-form";

export const metadata: Metadata = { title: "Password — Barrels" };
export const dynamic = "force-dynamic";

export default async function PasswordPage() {
  const session = await requireSessionDetails("/security/password");
  const security = await loadSecurity().catch(() => null);
  // No password yet (an email-code account): add one here, no second email.
  const adding = security !== null && !security.has_password;
  return (
    <AccountPage
      current="security"
      description={
        adding
          ? "Add a password to sign in without waiting for a code."
          : "Changing your password signs out your other devices. You stay signed in here."
      }
      securitySection="password"
      title="Password"
    >
      {adding ? (
        <AddPasswordForm
          email={session.user.email}
          proofFresh={security.password_proof_fresh ?? false}
        />
      ) : (
        <>
          {security ? (
            <p className="text-muted-foreground text-sm">
              {describePasswordAge(security.password_changed_at)}
            </p>
          ) : null}
          <ChangePasswordForm twoStep={security?.totp_enabled ?? false} />
        </>
      )}
    </AccountPage>
  );
}
