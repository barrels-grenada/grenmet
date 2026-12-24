import type { Metadata } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { signOutAction, signOutThisDeviceAction } from "@/app/actions";
import { APP_GROUPS, findRequestedApp } from "@/components/app-directory";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { getAppHrefs } from "@/lib/app-links";
import { fetchAppLabel } from "@/lib/handoff";
import { readQueryParam } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";

export const metadata: Metadata = { title: "Signed out — Barrels account" };
export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const APP_KEY = /^[a-z][a-z0-9-]{1,30}$/u;
// min-h-11 = 44 px, the tap target in this app's AGENTS.md.
const BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 py-2 font-medium text-foreground text-sm transition hover:bg-muted";

function appName(requested: string | null): string {
  const id = findRequestedApp(requested);
  for (const group of APP_GROUPS) {
    const app = group.apps.find((entry) => entry.id === id);
    if (app) return app.name;
  }
  return "this app";
}

/** A cookie can outlive its session (revoked by "sign out of all apps"). */
async function accountSessionIsLive(): Promise<boolean> {
  const token = await readSessionCookie();
  if (!token) return false;
  try {
    await exchangeSessionForAccessToken(token);
    return true;
  } catch (error) {
    if (isAuthApiError(error) && (error.status === 401 || error.status === 403))
      return false;
    throw error;
  }
}

/**
 * Where an app's Log out lands (ADR-0017). Sending the browser straight back to
 * the app would sign it in again through the still-live account session, so say
 * what happened and let the person choose.
 */
export default async function SignedOutPage({ searchParams }: PageProps) {
  noStore();
  const params = await searchParams;
  const requested = readQueryParam(params.app);
  const everywhere = readQueryParam(params.all) === "1";
  // Only the exact value the this-phone action sends; nothing from the query
  // string is rendered.
  const thisPhone = readQueryParam(params.done) === "phone";
  const accountSignedIn = await accountSessionIsLive();
  // A phone app's Sign out (ADR-0086) sends `device=1`: the phone is probably
  // shared, so offer to end this browser's account session, which an app sign-out
  // leaves alive.
  const phoneApp =
    readQueryParam(params.device) === "1" &&
    requested &&
    APP_KEY.test(requested)
      ? requested
      : null;

  if (phoneApp && !everywhere && accountSignedIn) {
    const label = (await fetchAppLabel(phoneApp, 1500)) ?? "the app";
    return (
      <AuthShell>
        <AuthHeading title={`You signed out of ${label}`}>
          This phone is still signed in to your Barrels account, so the next
          person to open a Barrels app here could use it as you. Sign out of
          Barrels on this phone too.
        </AuthHeading>
        <div className="flex flex-wrap gap-3">
          <form action={signOutThisDeviceAction}>
            <button className={BUTTON} type="submit">
              Sign out of Barrels on this phone
            </button>
          </form>
          <a className={BUTTON} href="/">
            Stay signed in
          </a>
        </div>
      </AuthShell>
    );
  }

  // "Sign out of Barrels on this phone" ends this browser's auth session only.
  // Say what that did not end, so a shared phone is not left trusting it.
  if (thisPhone && !everywhere && !accountSignedIn) {
    return (
      <AuthShell>
        <AuthHeading title="You're signed out of Barrels on this phone">
          We ended your Barrels sign-in on this phone. Apps already open on this
          phone stay signed in until you sign out of them or their session ends,
          and your other devices are still signed in. To end every session, sign
          in again and choose Sign out of all apps.
        </AuthHeading>
        <a className={BUTTON} href={SIGN_IN_HREF}>
          Sign in
        </a>
      </AuthShell>
    );
  }

  // `all=1` means the account's sessions were ended, but an app that already
  // holds its own session can still show the person until it next checks, so the
  // copy does not promise every app is closed. An app's own sign-out also lands
  // here once the account session is gone, and then only that app was ended.
  if (everywhere && !accountSignedIn) {
    return (
      <AuthShell>
        <AuthHeading title="You're signed out of your Barrels account">
          We ended your Barrels sessions everywhere. An app that is already open
          on this device may still show your name until you reload it, so close
          or reload it to be sure.
        </AuthHeading>
        <a className={BUTTON} href={SIGN_IN_HREF}>
          Sign in
        </a>
      </AuthShell>
    );
  }

  if (!accountSignedIn) {
    const known = findRequestedApp(requested);
    return (
      <AuthShell>
        <AuthHeading
          title={
            known
              ? `You signed out of ${appName(requested)}`
              : "You're signed out"
          }
        >
          Your Barrels account is not signed in on this browser. Other devices
          or apps may still be signed in. To end every session, sign in again
          and choose Sign out of all apps.
        </AuthHeading>
        <a className={BUTTON} href={SIGN_IN_HREF}>
          Sign in
        </a>
      </AuthShell>
    );
  }

  const name = appName(requested);
  const appHref = getAppHrefs()[findRequestedApp(requested) ?? "admin"];
  return (
    <AuthShell>
      <AuthHeading title={`You signed out of ${name}`}>
        You're still signed in to your Barrels account, so opening {name} again
        signs you straight back in. Sign out of all apps to end every session.
      </AuthHeading>
      <div className="flex flex-wrap gap-3">
        {findRequestedApp(requested) && appHref ? (
          <a className={BUTTON} href={appHref}>
            Sign in to {name} again
          </a>
        ) : null}
        <form action={signOutAction}>
          <input name="returnTo" type="hidden" value="/signed-out?all=1" />
          <button className={BUTTON} type="submit">
            Sign out of all apps
          </button>
        </form>
        <a className={BUTTON} href="/">
          Your account
        </a>
      </div>
    </AuthShell>
  );
}
