import { BARRELS_SUPPORT_EMAIL } from "@barrelsgd/ui/lib/support";
import type { Metadata, Route } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { redirect } from "next/navigation";
import { signOutThisDeviceAction } from "@/app/actions";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import {
  AppIdentity,
  asksContinueAs,
  FRONT_DOOR_APPS,
  frontDoorKey,
} from "@/components/front-door-apps";
import { accountPageUrlFor } from "@/lib/account-links";
import type { HandoffRequest, HandoffResult } from "@/lib/handoff";
import {
  continuePath,
  parseHandoffRequest,
  pkceFromQuery,
  startHandoff,
  withoutPrompt,
} from "@/lib/handoff";
import { returnForAccount } from "@/lib/return-for-account";
import { readQueryParam } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";
import { SESSION_MARK_FIELD, sessionMark } from "@/lib/session-mark";
import { signedInPerson, whoIsSigningInPath } from "@/lib/signed-in-person";
import { agreeDestinationForSession } from "@/lib/terms-api";
import { continueAsAccount, joinApp, signInAgain } from "./actions";

const ACCOUNT_APP = "account";

export const metadata: Metadata = { title: "Continue — Barrels account" };
export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Signing in is the confirmation: it comes back here with the account's id. The
 * account that was `expected` goes along: the page asks when another one signed in
 * by the time it is shown.
 */
function signInPath(
  request: HandoffRequest,
  expected: string | null,
  reauth = false
): Route {
  return `/?${new URLSearchParams({ app: request.app, returnTo: continuePath(request), ...(expected ? { account: expected } : {}), ...(reauth ? { reauth: "1" } : {}) })}`;
}

function Notice({ title, children }: { title: string; children: string }) {
  return (
    <AuthShell>
      <AuthHeading title={title}>{children}</AuthHeading>
      <a className="text-sm underline" href="/">
        Go to your account
      </a>
    </AuthShell>
  );
}

const PRIMARY_BUTTON =
  "bg-primary text-primary-foreground hover:bg-primary/90 inline-flex h-11 items-center justify-center rounded-lg text-sm font-medium";

/** The public client's PKCE fields, carried only when both are present. */
function PkceFields({ request }: { request: HandoffRequest }) {
  if (!(request.codeChallenge && request.redirectUri)) return null;
  return (
    <>
      <input
        name="code_challenge"
        type="hidden"
        value={request.codeChallenge}
      />
      <input name="code_challenge_method" type="hidden" value="S256" />
      <input name="redirect_uri" type="hidden" value={request.redirectUri} />
    </>
  );
}

/** `prompt=login`: never issue a code on the live session. No "Continue" button. */
function SignInAgainScreen({
  account,
  request,
}: {
  /** Only this account's session may end here; empty when it is not known. */
  account: string;
  request: HandoffRequest;
}) {
  return (
    <AuthShell>
      <AuthHeading title="Sign in again to continue">
        You signed out of this app on this phone. Sign in with your Barrels
        account again to open it.
      </AuthHeading>
      <form action={signInAgain} className="grid gap-3">
        <input name="account" type="hidden" value={account} />
        <input name="app" type="hidden" value={request.app} />
        <input name="state" type="hidden" value={request.state} />
        <input name="prompt" type="hidden" value="login" />
        <PkceFields request={request} />
        <button className={PRIMARY_BUTTON} type="submit">
          Sign in again
        </button>
      </form>
    </AuthShell>
  );
}

/** The account shown on "Continue as"; only a dead session means "sign in". */
async function shownAccount(
  sessionToken: string,
  request: HandoffRequest,
  expected: string | null
): Promise<{ id: string; name: string }> {
  try {
    const { user } = await exchangeSessionForAccessToken(sessionToken);
    return { id: user.id, name: user.full_name.trim() || user.email };
  } catch (error) {
    // Only a dead session, or a cookie that is no session (422), means "sign in"; an
    // outage must not look like one.
    if (isAuthApiError(error) && [401, 422].includes(error.status)) {
      redirect(signInPath(request, expected));
    }
    throw error;
  }
}

function ContinueAsScreen({
  account,
  appKey,
  name,
  request,
}: {
  /** The answer counts for this account only. */
  account: string;
  appKey: NonNullable<ReturnType<typeof frontDoorKey>>;
  name: string;
  request: HandoffRequest;
}) {
  return (
    <AuthShell>
      <AppIdentity appKey={appKey} />
      <AuthHeading title={`Continue as ${name}`}>
        Open {FRONT_DOOR_APPS[appKey].label} with this Barrels account, or use a
        different one.
      </AuthHeading>
      <form action={continueAsAccount} className="grid gap-3">
        <input name="account" type="hidden" value={account} />
        <input name="app" type="hidden" value={request.app} />
        <input name="state" type="hidden" value={request.state} />
        <input
          name="code_challenge"
          type="hidden"
          value={request.codeChallenge}
        />
        <input name="code_challenge_method" type="hidden" value="S256" />
        <input name="redirect_uri" type="hidden" value={request.redirectUri} />
        <button className={PRIMARY_BUTTON} type="submit">
          Continue as {name}
        </button>
      </form>
      <form action={signInAgain} className="grid gap-3">
        <input name="account" type="hidden" value={account} />
        <input name="app" type="hidden" value={request.app} />
        <input name="state" type="hidden" value={request.state} />
        <input
          name="code_challenge"
          type="hidden"
          value={request.codeChallenge}
        />
        <input name="code_challenge_method" type="hidden" value="S256" />
        <input name="redirect_uri" type="hidden" value={request.redirectUri} />
        <button
          className="border-border hover:bg-muted inline-flex h-11 items-center justify-center rounded-lg border text-sm font-medium"
          type="submit"
        >
          Use another account
        </button>
      </form>
    </AuthShell>
  );
}

function MfaEnrolScreen({ account }: { account: string | null }) {
  const securityHref = accountPageUrlFor(account, "/security") ?? "/";
  return (
    <AuthShell>
      <AuthHeading title="Set up two-step verification">
        Barrels staff tools need an authenticator. Set it up, save recovery
        codes, then sign in again with your code.
      </AuthHeading>
      <a className="text-sm underline" href={securityHref}>
        Open account security
      </a>
    </AuthShell>
  );
}

function MfaSignInScreen({
  account,
  request,
}: {
  /** The second step is for this account only. */
  account: string;
  request: HandoffRequest;
}) {
  return (
    <AuthShell>
      <AuthHeading title="Confirm your two-step sign-in">
        You signed in without your authenticator code. Sign in again using your
        authenticator or a saved recovery code, or confirm with your passkey.
      </AuthHeading>
      <div className="grid gap-3">
        <a
          className="inline-flex min-h-11 items-center text-sm underline"
          href={`/second-step?${new URLSearchParams({ account, returnTo: continuePath(request) })}`}
        >
          Use your passkey or a recovery code
        </a>
        <a
          className="inline-flex min-h-11 items-center text-sm underline"
          href={signInPath(request, null, true)}
        >
          Sign in again
        </a>
      </div>
    </AuthShell>
  );
}

function UnavailableScreen({
  account,
  mark,
  request,
}: {
  /** Sign out counts for this account only; empty when it is not known. */
  account: string;
  mark: string;
  request: HandoffRequest;
}) {
  return (
    <AuthShell>
      <AuthHeading title="This app is not set up for Barrels sign-in yet">
        This is not something you did wrong, and signing in again will not fix
        it. The app you tried to open has not been connected to Barrels sign-in
        yet. Email {BARRELS_SUPPORT_EMAIL} and tell us which app you were
        opening ({request.app}).
      </AuthHeading>
      <div className="grid grid-cols-2 gap-3">
        <a
          className="border-border hover:bg-muted inline-flex h-11 items-center justify-center rounded-lg border text-sm font-medium"
          href="/"
        >
          Go to your account
        </a>
        <form action={signOutThisDeviceAction}>
          <input name="account" type="hidden" value={account} />
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <button
            className="border-border hover:bg-muted h-11 w-full rounded-lg border text-sm font-medium"
            type="submit"
          >
            Sign out
          </button>
        </form>
      </div>
    </AuthShell>
  );
}

function JoinScreen({
  account,
  label,
  name,
  request,
}: {
  /** The request to join counts for this account only. */
  account: string;
  label: string;
  name: string;
  request: HandoffRequest;
}) {
  return (
    <AuthShell>
      <AuthHeading title={`Join ${label}?`}>
        {`An administrator approves access to ${label}. Join to send your request.`}{" "}
        <span className="wrap-anywhere">You are signed in as {name}.</span>
      </AuthHeading>
      <form action={joinApp} className="grid grid-cols-2 gap-3">
        <input name="account" type="hidden" value={account} />
        <input name="app" type="hidden" value={request.app} />
        <input name="state" type="hidden" value={request.state} />
        <PkceFields request={request} />
        <a
          className="border-border hover:bg-muted inline-flex h-11 items-center justify-center rounded-lg border text-sm font-medium"
          href="/"
        >
          Not now
        </a>
        <button className={PRIMARY_BUTTON} type="submit">
          Join {label}
        </button>
      </form>
    </AuthShell>
  );
}

async function handoffResultScreen(
  request: HandoffRequest,
  result: Exclude<
    HandoffResult,
    {
      kind:
        | "redirect"
        | "sign-in"
        | "reauth"
        | "agree"
        | "join"
        | "mfa-sign-in";
    }
  >,
  /** Who was already confirmed for this request; null looks it up. */
  confirmed: { id: string } | null
) {
  switch (result.kind) {
    case "mfa-enrol": {
      const person = confirmed ?? (await signedInPerson().catch(() => null));
      return <MfaEnrolScreen account={person?.id ?? null} />;
    }
    case "unavailable": {
      const person = confirmed ?? (await signedInPerson().catch(() => null));
      return (
        <UnavailableScreen
          account={person?.id ?? ""}
          mark={await sessionMark()}
          request={request}
        />
      );
    }
    case "pending":
      return (
        <Notice title={`Waiting for approval to use ${result.label}`}>
          Your request was sent. You can sign in once an administrator approves
          it.
        </Notice>
      );
    case "denied":
      return (
        <AuthShell>
          <AuthHeading title={`You don't have access to ${result.label}`}>
            Name the organisation you work for. Its administrator decides, and
            you get an email.
          </AuthHeading>
          <a
            className={PRIMARY_BUTTON}
            href={`/organisations/join?${new URLSearchParams({ app: request.app })}`}
          >
            Ask to join
          </a>
          <a className="text-sm underline" href="/">
            Go to your account
          </a>
        </AuthShell>
      );
    default:
      return null;
  }
}

/**
 * Whether the account that signed in or was confirmed one step ago is still the
 * one of the session that the code is asked for, so the answer holds to the end.
 * When it is not, the person is asked: on this page for an app that asks first,
 * otherwise on the sign-in page.
 */
async function namedAccount(
  named: string | null,
  asksFirst: boolean,
  sessionToken: string,
  request: HandoffRequest
) {
  if (!(named || asksFirst)) return { confirmed: false, person: null };
  const person = await shownAccount(sessionToken, request, named);
  const confirmed = person.id === named;
  if (!(confirmed || asksFirst)) {
    redirect(whoIsSigningInPath(continuePath(request)));
  }
  return { confirmed, person };
}

/**
 * Single sign-on (ADR-0017): an app sent the browser here. If the account is
 * signed in, hand off straight back; otherwise sign in first.
 */
export default async function ContinuePage({ searchParams }: PageProps) {
  noStore();
  const params = await searchParams;
  const request = parseHandoffRequest(
    readQueryParam(params.app),
    readQueryParam(params.state),
    pkceFromQuery((name) => readQueryParam(params[name]) ?? null)
  );
  if (!request) {
    return (
      <Notice title="That link didn't work">
        Go back to the app and choose Sign in again.
      </Notice>
    );
  }

  const sessionToken = await readSessionCookie();
  const expected = readQueryParam(params.account);
  if (!sessionToken) redirect(signInPath(withoutPrompt(request), expected));

  // The app asked for a fresh credential (`prompt=login`, after its sign-out on a
  // shared phone): never issue a code on this live session. No "Continue" button.
  if (request.promptLogin) {
    const shown = await signedInPerson().catch(() => null);
    return <SignInAgainScreen account={shown?.id ?? ""} request={request} />;
  }

  // An everyday phone app asks "Continue as <name>" first, so a shared phone
  // never opens the app as the last account by accident (#3755). Staff tools and
  // the scanner are not in this list, and `prompt=login` was handled above.
  const appKey = frontDoorKey(request.app);
  const asksFirst = asksContinueAs(request);

  const { confirmed, person } = await namedAccount(
    expected,
    asksFirst,
    sessionToken,
    request
  );

  // A new Terms or Privacy Notice version shows the one "Agree" screen first, then
  // comes back here (#3419).
  // The account app is exempt: a person who will not agree must still reach it to
  // delete their account, see their sessions and sign out.
  const here =
    confirmed && person
      ? returnForAccount(continuePath(request), person.id)
      : continuePath(request);
  // An app that does not ask first opens only for the account that agrees.
  const names = { namesAccount: !asksFirst };
  const agree =
    request.app === ACCOUNT_APP
      ? null
      : await agreeDestinationForSession(sessionToken, here, names);
  if (agree) redirect(agree);

  if (asksFirst && appKey && person && !confirmed) {
    return (
      <ContinueAsScreen
        account={person.id}
        appKey={appKey}
        name={person.name}
        request={request}
      />
    );
  }

  // A self-service app needs no question: the API hands the code over and the
  // app's own callback (which checks `state`) does the joining (#3081). Only a
  // staff app keeps a screen here: its access request.
  const result = await startHandoff(request, sessionToken);
  if (result.kind === "redirect") redirect(result.url);
  if (result.kind === "sign-in") redirect(signInPath(request, expected));
  // Staff tools and the scanner never open on an old sign-in (ADR-0086 f): sign in
  // again, then this page runs again on the new session and the code is issued.
  if (result.kind === "reauth") redirect(signInPath(request, expected, true));
  // The server's own terms gate (#3661) caught what the page check missed (a
  // lookup that failed open): show the Agree screen, then come back here.
  if (result.kind === "agree") {
    const destination = await agreeDestinationForSession(
      sessionToken,
      here,
      names
    );
    if (destination) redirect(destination);
    return await handoffResultScreen(request, { kind: "unavailable" }, person);
  }
  if (result.kind === "join" || result.kind === "mfa-sign-in") {
    const { id, name } = await shownAccount(sessionToken, request, expected);
    return result.kind === "join" ? (
      <JoinScreen
        account={id}
        label={result.label}
        name={name}
        request={request}
      />
    ) : (
      <MfaSignInScreen account={id} request={request} />
    );
  }
  return await handoffResultScreen(request, result, person);
}
