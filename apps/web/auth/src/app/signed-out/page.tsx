import type { Metadata } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { signOutAction, signOutThisDeviceAction } from "@/app/actions";
import { APP_GROUPS, findRequestedApp } from "@/components/app-directory";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { getAppHrefs } from "@/lib/app-links";
import { fetchAppLabel } from "@/lib/handoff";
import { reportError } from "@/lib/report-error";
import { readQueryParam } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";
import { whoIsSigningInPath } from "@/lib/signed-in-person";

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

/** Ended (401), refused (403), or a cookie that holds no session (422). */
const NO_LIVE_SESSION = new Set([401, 403, 422]);

/**
 * The account that is signed in here, or null. A cookie can outlive its session
 * (revoked by "sign out of all apps"). `unknown` in an outage.
 */
async function liveAccount(): Promise<
  { id: string; name: string } | "unknown" | null
> {
  const token = await readSessionCookie();
  if (!token) return null;
  try {
    const { user } = await exchangeSessionForAccessToken(token);
    return { id: user.id, name: user.full_name.trim() || user.email };
  } catch (error) {
    if (isAuthApiError(error) && NO_LIVE_SESSION.has(error.status)) return null;
    reportError(error, "auth-session");
    return "unknown";
  }
}

/**
 * The app was left, but nobody can say whether the account session is still open
 * here. The form names no account, so it ends this browser's session only.
 */
function MayStillBeSignedIn({
  app,
  everywhere,
}: {
  app: string;
  everywhere: boolean;
}) {
  return (
    <AuthShell>
      <AuthHeading
        title={everywhere ? "You're signed out" : `You signed out of ${app}`}
      >
        {everywhere
          ? "We ended the Barrels sessions of the account you signed out of. "
          : null}
        We could not check whether this browser is still signed in to Barrels.
        If it is, the next person here could open an app under that name. Sign
        out of Barrels on this browser too.
      </AuthHeading>
      <form action={signOutAction}>
        <input name="returnTo" type="hidden" value="/signed-out" />
        <button className={BUTTON} type="submit">
          Sign out of Barrels on this browser
        </button>
      </form>
    </AuthShell>
  );
}

/**
 * An app's "Sign out of all apps" was pressed on a page of another account than the
 * one signed in to it now. No sign-out button: it would end that person's sessions.
 */
function NobodySignedOut({ requested }: { requested: string | null }) {
  const id = findRequestedApp(requested);
  const href = id ? getAppHrefs()[id] : null;
  const app = appName(requested);
  return (
    <AuthShell>
      <AuthHeading title="Nobody was signed out">
        The page you used was opened for another account than the one that is
        signed in to {app} now, so we ended nothing. Open {app} again and check
        whose name it shows. If it is not yours, ask that person first: signing
        out there can also end their sessions on other devices.
      </AuthHeading>
      <div className="flex flex-wrap gap-3">
        {href ? (
          <a className={BUTTON} href={href}>
            Open {app}
          </a>
        ) : null}
        <a className={BUTTON} href={whoIsSigningInPath(null)}>
          Choose an account
        </a>
      </div>
    </AuthShell>
  );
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
  if (readQueryParam(params.kept) === "1") {
    return <NobodySignedOut requested={requested} />;
  }
  // The sign-out buttons below are for this account only.
  const account = await liveAccount();
  if (account === "unknown") {
    return (
      <MayStillBeSignedIn app={appName(requested)} everywhere={everywhere} />
    );
  }
  // A phone app's Sign out (ADR-0086) sends `device=1`: the phone is probably
  // shared, so offer to end this browser's account session, which an app sign-out
  // leaves alive.
  const phoneApp =
    readQueryParam(params.device) === "1" &&
    requested &&
    APP_KEY.test(requested)
      ? requested
      : null;

  if (phoneApp && !everywhere && account) {
    const label = (await fetchAppLabel(phoneApp, 1500)) ?? "the app";
    return (
      <AuthShell>
        <AuthHeading title={`You signed out of ${label}`}>
          <span className="wrap-anywhere">
            This phone is still signed in to Barrels as {account.name}, so the
            next person to open a Barrels app here could use it as{" "}
            {account.name}. Sign out of Barrels on this phone too.
          </span>
        </AuthHeading>
        <div className="flex flex-wrap gap-3">
          <form action={signOutThisDeviceAction}>
            <input name="account" type="hidden" value={account.id} />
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
  if (thisPhone && !everywhere && !account) {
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
  if (everywhere && !account) {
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

  if (!account) {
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

  // `all=1` with a live account: the app ended every session of the person who
  // left, and somebody else is signed in on this browser. No sign-out button here:
  // it would end that other person's sessions.
  if (everywhere) {
    return (
      <AuthShell>
        <AuthHeading title="You're signed out">
          <span className="wrap-anywhere">
            We ended the Barrels sessions of the account you signed out of. This
            browser is still signed in as {account.name}, and that sign-in was
            not ended.
          </span>
        </AuthHeading>
        <a className={BUTTON} href={whoIsSigningInPath(null)}>
          Choose an account
        </a>
      </AuthShell>
    );
  }

  const name = appName(requested);
  const appHref = getAppHrefs()[findRequestedApp(requested) ?? "admin"];
  return (
    <AuthShell>
      <AuthHeading title={`You signed out of ${name}`}>
        <span className="wrap-anywhere">
          This browser is still signed in to Barrels as {account.name}, so
          opening {name} again signs in as {account.name}. Sign out of all apps
          ends every session of that account.
        </span>
      </AuthHeading>
      <div className="flex flex-wrap gap-3">
        {findRequestedApp(requested) && appHref ? (
          <a className={BUTTON} href={appHref}>
            Sign in to {name} again
          </a>
        ) : null}
        <form action={signOutAction}>
          <input name="account" type="hidden" value={account.id} />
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
