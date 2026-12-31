import type { Metadata } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { signOutAction, signOutThisDeviceAction } from "@/app/actions";
import { APP_GROUPS, findRequestedApp } from "@/components/app-directory";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { secondaryButtonClass } from "@/components/form-styles";
import { getAppHrefs } from "@/lib/app-links";
import { fetchAppLabel } from "@/lib/handoff";
import { reportError } from "@/lib/report-error";
import { readQueryParam } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";
import { SESSION_MARK_FIELD, sessionMark } from "@/lib/session-mark";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";
import { whoIsSigningInPath } from "@/lib/signed-in-person";

export const metadata: Metadata = { title: "Signed out — Barrels account" };
export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const APP_KEY = /^[a-z][a-z0-9-]{1,30}$/u;
/** The account page that has "Sign out everywhere". */
const TO_END_EVERY_SESSION =
  "To end every session, sign in again and choose Sign out everywhere under Your devices in your account.";
// min-h-11 = 44 px, the tap target in this app's AGENTS.md.
const BUTTON = secondaryButtonClass;

function appName(requested: string | null): string {
  const id = findRequestedApp(requested);
  for (const group of APP_GROUPS) {
    const app = group.apps.find((entry) => entry.id === id);
    if (app) return app.name;
  }
  return "this app";
}

function phoneAppKey(requested: string | null): string | null {
  return requested && APP_KEY.test(requested) ? requested : null;
}

/** A locked sign-in names nobody, but its cookie is still here to be ended. */
async function hasSignIn(account: object | "unknown" | null): Promise<boolean> {
  return account !== null || (await readSessionCookie()) !== null;
}

/** An account id; it is compared with the signed-in account, never shown. */
const ACCOUNT_ID = /^[a-z0-9-]{1,64}$/iu;

/**
 * The account whose "Sign out everywhere" failed, or null for a plain "Sign out". Null
 * too when somebody else is signed in here by now.
 */
function everywhereFor(
  params: Awaited<PageProps["searchParams"]>,
  account: { id: string } | "unknown" | null
): string | null {
  const asked = readQueryParam(params.account);
  if (readQueryParam(params.try) !== "all" || !asked) return null;
  if (!ACCOUNT_ID.test(asked)) return null;
  const isOther = account && account !== "unknown" && account.id !== asked;
  return isOther ? null : asked;
}

/** Ended (401), refused (403), or a cookie that holds no session (422). */
const NO_LIVE_SESSION = new Set([401, 403, 422]);

/**
 * The account that is signed in here, or null. A cookie can outlive its session
 * (revoked by "Sign out everywhere"). `unknown` in an outage, and for a work
 * sign-in that is locked after its hour.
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
    // Locked, not ended: an unlock in a staff app would bring it back.
    if (isAuthApiError(error) && error.code === "session_idle") {
      return "unknown";
    }
    if (isAuthApiError(error) && NO_LIVE_SESSION.has(error.status)) return null;
    reportError(error, "auth-session");
    return "unknown";
  }
}

/**
 * The app was left, but nobody can say whether the account session is still open
 * here. The form names no account, so it never reaches another device.
 */
function MayStillBeSignedIn({
  app,
  everywhere,
  mark,
}: {
  app: string;
  everywhere: boolean;
  mark: string;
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
        <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
        <button className={BUTTON} type="submit">
          Sign out of Barrels on this browser
        </button>
      </form>
    </AuthShell>
  );
}

/**
 * An app or a page of this site asked for the sign-out, and nobody confirmed it. The
 * button tries the same again, for the account that is signed in here when that is known.
 */
function NotSignedOut({
  account,
  everywhere,
  mark,
}: {
  account: { id: string; name: string } | null;
  /** The account that asked for "Sign out everywhere". */
  everywhere: string | null;
  /** The session that is here now: "Try again" ends no later one. */
  mark: string;
}) {
  const thisDevice = everywhere ?? account?.id;
  return (
    <AuthShell>
      <AuthHeading title="You may still be signed in">
        <span className="wrap-anywhere">
          {everywhere
            ? "We could not sign you out everywhere"
            : "We could not sign this browser out of Barrels"}
          {account ? ` for ${account.name}` : null}. The apps that were opened
          here{everywhere ? " and on your other devices" : null} may still be
          open for the next person. Please try again.
        </span>
      </AuthHeading>
      <div className="grid gap-3">
        {everywhere ? (
          <form action={signOutAction}>
            <input name="account" type="hidden" value={everywhere} />
            <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
            <input name="returnTo" type="hidden" value="/signed-out?all=1" />
            <button className={BUTTON} type="submit">
              Try again
            </button>
          </form>
        ) : null}
        <form action={signOutThisDeviceAction}>
          {thisDevice ? (
            <input name="account" type="hidden" value={thisDevice} />
          ) : null}
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <button className={BUTTON} type="submit">
            {everywhere ? "Sign out on this device only" : "Try again"}
          </button>
        </form>
      </div>
    </AuthShell>
  );
}

/** No account session is left in this browser: the next person signs in to the app. */
function NothingLeft({ requested }: { requested: string | null }) {
  const known = findRequestedApp(requested);
  const knownHref = known ? getAppHrefs()[known] : undefined;
  const left = appName(requested);
  return (
    <AuthShell>
      <AuthHeading
        title={known ? `You signed out of ${left}` : "You're signed out"}
      >
        Your Barrels account is not signed in on this device. An app that is
        already open may show your name until you reload it. Your other devices
        may still be signed in. {TO_END_EVERY_SESSION}
      </AuthHeading>
      <a className={BUTTON} href={knownHref ?? SIGN_IN_HREF}>
        {knownHref ? `Sign in to ${left}` : "Sign in"}
      </a>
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
  // Only the exact values that a sign-out sends; no text from the query is shown.
  const done = readQueryParam(params.done);
  const thisDevice = done === "phone";
  // The sign-out buttons below are for this account only.
  const account = await liveAccount();
  const mark = await sessionMark();
  const notEnded = done === "not-ended" && !everywhere;
  if (notEnded && (await hasSignIn(account))) {
    return (
      <NotSignedOut
        account={account === "unknown" ? null : account}
        everywhere={everywhereFor(params, account)}
        mark={mark}
      />
    );
  }
  if (account === "unknown") {
    return (
      <MayStillBeSignedIn
        app={appName(requested)}
        everywhere={everywhere}
        mark={mark}
      />
    );
  }
  // A phone app's Sign out (device=1, ADR-0086) ends only that app's session.
  // On a shared phone, offer to end the browser's Barrels sign-in too.
  const phoneApp =
    readQueryParam(params.device) === "1" ? phoneAppKey(requested) : null;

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
        <div className="grid gap-3">
          <form action={signOutThisDeviceAction}>
            <input name="account" type="hidden" value={account.id} />
            <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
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

  // "Sign out" ends this browser's account session and the apps opened with it. An
  // app opened before the browser was remembered can stay, so say how to check.
  if (thisDevice && !everywhere && !account) {
    return (
      <AuthShell>
        <AuthHeading title="You're signed out on this device">
          We ended your Barrels sign-in here and the apps you opened with it. If
          an app still shows your name, reload it, and sign out there if your
          name stays. Your other devices are still signed in.{" "}
          {TO_END_EVERY_SESSION}
        </AuthHeading>
        <a className={BUTTON} href={SIGN_IN_HREF}>
          Sign in
        </a>
      </AuthShell>
    );
  }

  // The API did not confirm the end: only this browser's own sign-in is surely gone.
  if (notEnded) {
    return (
      <AuthShell>
        <AuthHeading title="Your sign-in was cleared on this device">
          We could not confirm that the apps you opened with it are signed out.
          Open each of them on this device and sign out there.{" "}
          {TO_END_EVERY_SESSION}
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

  if (!account) return <NothingLeft requested={requested} />;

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
          opening {name} again signs in as {account.name}. Sign out on this
          device ends that here. Sign out everywhere ends every session of that
          account, on every device.
        </span>
      </AuthHeading>
      <div className="grid gap-3">
        {findRequestedApp(requested) && appHref ? (
          <a className={BUTTON} href={appHref}>
            Sign in to {name} again
          </a>
        ) : null}
        <form action={signOutThisDeviceAction}>
          <input name="account" type="hidden" value={account.id} />
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <button className={BUTTON} type="submit">
            Sign out on this device
          </button>
        </form>
        <form action={signOutAction}>
          <input name="account" type="hidden" value={account.id} />
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <input name="returnTo" type="hidden" value="/signed-out?all=1" />
          <button className={BUTTON} type="submit">
            Sign out everywhere
          </button>
        </form>
        <a className={BUTTON} href="/">
          Your account
        </a>
      </div>
    </AuthShell>
  );
}
