import { userPublicSchema } from "@barrelsgd/api-client";
import { SessionUserProvider } from "@barrelsgd/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { GmsAdminShell } from "@/components/layout/gms-admin-shell";
import { getAuthConfig } from "@/lib/auth-config";
import { ownMenuRights } from "@/lib/own-menu-rights";
import { ownProfileImageUrl } from "@/lib/own-profile-image";
import { reportError } from "@/lib/report-error";
import type { SessionUserPublic } from "@/lib/server-session";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/server-session";
import { signInPath } from "@/lib/sign-in-path";
import { NO_MENU_RIGHTS } from "@/navigation/sidebar-items";

/** Protects admin routes even when proxy does not run in development. */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sessionToken = await readSessionCookie();
  const signIn = signInPath((await headers()).get("x-return-to"));

  if (!sessionToken) {
    redirect(signIn);
  }

  let user: SessionUserPublic | undefined;
  let avatar: string | undefined;
  let menuRights = NO_MENU_RIGHTS;
  let mfaDetail: string | undefined;
  try {
    const response = await exchangeSessionForAccessToken(sessionToken);
    // The photo and the menu rights never reject, so they run beside the staff
    // check without adding a round trip or changing how auth failures are handled.
    const [, photo, rights] = await Promise.all([
      authApiFetch("/auth/staff/me", userPublicSchema, {
        method: "GET",
        accessToken: response.access_token,
      }),
      ownProfileImageUrl(response.user.id, response.access_token, {
        fetchMyPhoto: authApiFetch,
        report: reportError,
      }),
      ownMenuRights(response.access_token, {
        fetchMyAccess: authApiFetch,
        report: reportError,
      }),
    ]);
    user = response.user;
    avatar = photo;
    menuRights = rights;
  } catch (error) {
    // An expired session (401) is normal; an unreachable auth API is not.
    if (
      isAuthApiError(error) &&
      error.status === 403 &&
      (error.detail.startsWith("Set up two-step verification") ||
        error.detail.startsWith("Sign in again with your authenticator"))
    ) {
      mfaDetail = error.detail;
    } else {
      reportError(error, "session");
      redirect(signIn);
    }
  }

  if (mfaDetail) {
    return (
      <main className="mx-auto max-w-xl space-y-4 p-6">
        <h1 className="text-foreground text-xl font-semibold">
          Two-step verification required
        </h1>
        <p className="text-muted-foreground">{mfaDetail}</p>
        <a
          className="text-primary block underline"
          href={new URL("/security", getAuthConfig().authAppUrl).toString()}
        >
          Open account security
        </a>
        <a className="text-primary block underline" href="/signin">
          Sign in again
        </a>
      </main>
    );
  }
  if (!user) {
    redirect(signIn);
  }

  return (
    <SessionUserProvider user={user}>
      <GmsAdminShell
        menuRights={menuRights}
        user={{
          avatar,
          email: user.email,
          name: user.full_name ?? user.email,
        }}
      >
        {children}
      </GmsAdminShell>
    </SessionUserProvider>
  );
}
