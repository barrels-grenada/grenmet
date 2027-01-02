import { userPublicSchema } from "@barrelsgd/api-client";
import { SessionUserProvider } from "@barrelsgd/auth";
import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { ownMenuRights } from "@/lib/own-menu-rights";
import { ownProfileImageUrl } from "@/lib/own-profile-image";
import { reportError } from "@/lib/report-error";
import type { SessionUserPublic } from "@/lib/server-session";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  isAuthApiError,
  readMyAccess,
  readSessionCookie,
} from "@/lib/server-session";
import { servicesMoved } from "@/lib/services-moved";
import { signInPath } from "@/lib/sign-in-path";
import { switchedOn } from "@/lib/switched-on";
import type { MenuRights } from "@/navigation/sidebar-items";
import { MENU_SWITCHES, NO_MENU_RIGHTS } from "@/navigation/sidebar-items";

export interface AdmittedStaff {
  avatar?: string;
  /** All off unless the layout asked for them (`withMenuRights`). */
  menuRights: MenuRights;
  /** Release switches that are on, of those in the menu; read with the rights. */
  switchedOn: ReadonlySet<string>;
  user: SessionUserPublic;
}

/**
 * The one staff gate of this app, used by the portal layout and the
 * documentation layout. It protects the pages even when the proxy does not run
 * in development. `render` is called only for a signed-in staff member; anyone
 * else is redirected to sign-in or shown the two-step verification message.
 * `withMenuRights` also reads which hidden modules come back into the menu; only
 * a layout that shows the menu asks for it.
 */
export async function admitStaff(
  render: (staff: AdmittedStaff) => ReactNode,
  { withMenuRights = false }: { readonly withMenuRights?: boolean } = {}
): Promise<ReactNode> {
  const sessionToken = await readSessionCookie();
  const signIn = signInPath((await headers()).get("x-return-to"));

  if (!sessionToken) {
    redirect(signIn);
  }

  let user: SessionUserPublic | undefined;
  let avatar: string | undefined;
  let menuRights = NO_MENU_RIGHTS;
  let on: ReadonlySet<string> = new Set();
  let mfaDetail: string | undefined;
  try {
    const response = await exchangeSessionForAccessToken(sessionToken);
    // The photo and the menu rights never reject, so they run beside the staff
    // check without adding a round trip or changing how auth failures are handled.
    const [, photo, rights, switches] = await Promise.all([
      authApiFetch("/auth/staff/me", userPublicSchema, {
        method: "GET",
        accessToken: response.access_token,
      }),
      ownProfileImageUrl(response.user.id, response.access_token, {
        fetchMyPhoto: authApiFetch,
        report: reportError,
      }),
      withMenuRights
        ? ownMenuRights(response.access_token, {
            readMyAccess,
            report: reportError,
          })
        : NO_MENU_RIGHTS,
      switchedOn(withMenuRights ? MENU_SWITCHES : []),
    ]);
    user = response.user;
    avatar = photo;
    // Once Janitor has moved, it is in the menu of Operations. Asked only for the
    // people who have it, so nobody else waits for the answer.
    menuRights =
      rights.janitor && (await servicesMoved())
        ? { ...rights, janitor: false, janitorProblems: false }
        : rights;
    on = switches;
  } catch (error) {
    // An expired session (401) is normal; an unreachable auth API is not.
    if (
      isAuthApiError(error) &&
      error.status === 403 &&
      twoStepProblemIn(error.detail)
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
      {render({ avatar, menuRights, switchedOn: on, user })}
    </SessionUserProvider>
  );
}
