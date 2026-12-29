import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { SettingsSection } from "@/components/settings-rows";
import { requireSessionDetails } from "@/lib/session";
import { loadSecurity } from "../actions";
import { SessionsList } from "./sessions-list";

export const metadata: Metadata = { title: "Your devices — Barrels" };
export const dynamic = "force-dynamic";

export default async function SessionsPage() {
  const session = await requireSessionDetails("/security/sessions");
  const security = await loadSecurity(session.user.id).catch(() => null);

  return (
    <AccountPage
      current="security"
      description="Devices and apps signed in to your account. Sign out any you don't recognise."
      securitySection="sessions"
      title="Your devices"
    >
      {security ? (
        <SessionsList
          account={session.user.id}
          currentSessionId={session.session.id}
          sessions={security.sessions}
        />
      ) : (
        <p className="text-destructive text-sm" role="alert">
          Your devices could not be loaded. Refresh to try again.
        </p>
      )}

      <SettingsSection title="Danger zone">
        <div className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <h3 className="text-foreground text-sm font-medium">
              Sign out everywhere
            </h3>
            <p className="text-muted-foreground text-sm">
              Ends every session on every device, including this one. You will
              need to sign in again here.
            </p>
          </div>
          <form action="/auth/logout-all" method="post">
            <input name="account" type="hidden" value={session.user.id} />
            <button
              className="border-destructive/30 text-destructive hover:bg-destructive/10 rounded-lg border px-3 py-1.5 text-sm font-medium transition"
              type="submit"
            >
              Sign out every device, including this one
            </button>
          </form>
        </div>
      </SettingsSection>
    </AccountPage>
  );
}
