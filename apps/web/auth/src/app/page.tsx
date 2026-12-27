import { appById } from "@barrelsgd/ui/lib/app-catalogue";
import type { Metadata, Route } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { redirect } from "next/navigation";
import { AgreementLine } from "@/components/agreement-line";
import { getAppDisplayName } from "@/components/app-directory";
import { AuthColumns } from "@/components/auth-columns";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { EmailCodeForm } from "@/components/EmailCodeForm";
import {
  AppIdentity,
  asksContinueAs,
  BarrelsAppsRow,
  frontDoorKey,
} from "@/components/front-door-apps";
import { OrDivider } from "@/components/or-divider";
import { PasskeySignIn } from "@/components/passkey-sign-in";
import { PasswordSignIn } from "@/components/password-sign-in";
import {
  GoogleSignInLink,
  MoreWaysToSignIn,
} from "@/components/sign-in-options";
import { WhoIsSigningIn } from "@/components/who-is-signing-in";
import { accountPageUrlFor } from "@/lib/account-links";
import { getAppHrefs } from "@/lib/app-links";
import {
  APP_LABEL_TIMEOUT_MS,
  fetchAppLabel,
  handoffRequestFromReturnTo,
} from "@/lib/handoff";
import { reportError } from "@/lib/report-error";
import { accountOfReturn, returnForAccount } from "@/lib/return-for-account";
import {
  getRequestedAppName,
  getSafeReturnTo,
  readQueryParam,
} from "@/lib/return-to";
import type { SessionAccessTokenResponse } from "@/lib/session";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";
import { signInPath } from "@/lib/sign-in-links";
import { agreeDestination } from "@/lib/terms-api";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

interface SessionState {
  pageError: string | null;
  sessionData: SessionAccessTokenResponse | null;
}

async function loadSessionState(): Promise<SessionState> {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    return {
      pageError: null,
      sessionData: null,
    };
  }

  try {
    return {
      pageError: null,
      sessionData: await exchangeSessionForAccessToken(sessionToken),
    };
  } catch (error) {
    reportError(error, "auth-session");
    return {
      pageError:
        isAuthApiError(error) && error.status === 401
          ? "Your saved session is no longer valid. Sign in again to continue."
          : "The auth service is unavailable right now. Try again in a moment.",
      sessionData: null,
    };
  }
}

function signedOutNotice(
  pageError: string | null,
  sessionParam: string | null,
  noticeParam: string | null
): string | null {
  if (pageError) return pageError;
  if (sessionParam === "expired") {
    return "Your session expired. Sign in again to continue.";
  }
  // Fixed codes only: an unknown notice shows nothing, and no query text is echoed.
  if (noticeParam === "email-changed") {
    return "Your email address has changed. Sign in with the new address.";
  }
  return null;
}

const BARRELS_ACCOUNT_LABEL = "Barrels account";

/**
 * "Sign in or create an account", for the app when one is named. An app the
 * sign-in page has no name for (Bookings) is named from the app registry, and
 * the plain heading is used if the registry is slow or down.
 */
async function codeFirstHeading(
  directoryLabel: string | null,
  handoffApp: string | null
): Promise<string> {
  const label =
    directoryLabel ??
    (handoffApp ? await fetchAppLabel(handoffApp, APP_LABEL_TIMEOUT_MS) : null);
  if (!label) return "Sign in or create an account";
  // The account itself is not an app you make an account "for" (#2797).
  if (label.trim().toLowerCase() === BARRELS_ACCOUNT_LABEL.toLowerCase())
    return "Sign in or create a Barrels account";
  return `Sign in or create an account for ${label}`;
}

/**
 * The code screen's heading. A Barrels app with an icon block is already named
 * there ("You are signing in to Bookings"), so the heading does not name it a
 * second time (audit, 15 Dec 2026).
 */
async function codeScreenHeading(
  directoryLabel: string | null,
  handoffApp: string | null,
  iconKey: ReturnType<typeof frontDoorKey>
): Promise<string> {
  const heading = await codeFirstHeading(directoryLabel, handoffApp);
  return iconKey && heading.startsWith("Sign in or create an account for ")
    ? "Sign in or create an account"
    : heading;
}

/**
 * This URL is the sign-in form when signed out, and it sends a signed-in visitor
 * to the account app, so the title follows the session cookie. Presence only: no second session
 * exchange here (the page does that once, below).
 */
export async function generateMetadata({
  searchParams,
}: PageProps): Promise<Metadata> {
  const params = await searchParams;
  const reauthenticating = readQueryParam(params.reauth) === "1";
  const hasSessionCookie = await readSessionCookie();
  if (hasSessionCookie && !reauthenticating) {
    if (readQueryParam(params.ask) === "1") {
      return { title: "Who is signing in?" };
    }
    return { title: "Your account" };
  }
  const appLabel = getAppDisplayName(
    getRequestedAppName(
      readQueryParam(params.app),
      getSafeReturnTo(readQueryParam(params.returnTo))
    )
  );
  return { title: appLabel ? `Sign in to ${appLabel}` : "Sign in" };
}

interface ScreenProps {
  /** False where the page keeps its form while a session exists, or it would ask forever. */
  askWhenSignedIn: boolean;
  iconKey: ReturnType<typeof frontDoorKey>;
  notice: string | null;
  requestedApp: string | null;
  returnTo: Route | null;
}

function NoticeBanner({ notice }: { notice: string | null }) {
  if (!notice) return null;
  return (
    <div
      className="border-border bg-muted text-foreground rounded-lg border px-4 py-3 text-sm"
      role="status"
    >
      {notice}
    </div>
  );
}

function PublicWarningsLink({ app }: { app: string | null }) {
  if (app !== "gmsdash") return null;
  return (
    <a
      className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
      href={
        new URL("/alerts", getAppHrefs().weather ?? appById("weather")?.url)
          .href
      }
    >
      Read warnings without signing in
    </a>
  );
}

function PasswordScreen({
  askWhenSignedIn,
  heading,
  iconKey,
  notice,
  reauthenticating,
  requestedApp,
  returnTo,
}: ScreenProps & { heading: string; reauthenticating: boolean }) {
  return (
    <AuthShell columns>
      <AuthColumns
        after={iconKey ? <BarrelsAppsRow current={iconKey} /> : null}
        intro={
          <>
            {iconKey ? <AppIdentity appKey={iconKey} /> : null}
            <AuthHeading title={heading}>
              Use your email and password, or continue with Google.
            </AuthHeading>
            <NoticeBanner notice={notice} />
          </>
        }
      >
        <PasswordSignIn
          appName={requestedApp}
          askWhenSignedIn={askWhenSignedIn}
          codeHref={
            // On a reauthentication step the link keeps `reauth`, or the existing
            // session would send the person straight back to /continue.
            reauthenticating
              ? signInPath("/", {
                  app: requestedApp,
                  reauth: true,
                  returnTo,
                })
              : signInPath("/", { app: requestedApp, ask: true, returnTo })
          }
          returnTo={returnTo}
        />
        <PublicWarningsLink app={requestedApp} />
      </AuthColumns>
    </AuthShell>
  );
}

// One screen for a new and a returning person: the same emailed code signs
// in or creates the account, so nothing here depends on which it is.
function CodeScreen({
  askWhenSignedIn,
  heading,
  iconKey,
  notice,
  reauthenticating,
  requestedApp,
  returnTo,
}: ScreenProps & {
  heading: string;
  reauthenticating: boolean;
}) {
  const passwordHref = signInPath("/", {
    app: requestedApp,
    ask: !reauthenticating,
    method: "password",
    reauth: reauthenticating,
    returnTo,
  });
  return (
    <AuthShell columns>
      <EmailCodeForm
        after={iconKey ? <BarrelsAppsRow current={iconKey} /> : null}
        agreement={false}
        askWhenSignedIn={askWhenSignedIn}
        identity={iconKey ? <AppIdentity appKey={iconKey} /> : null}
        intro={
          <>
            <AuthHeading title={heading}>
              {reauthenticating
                ? "Sign in again to go on. Use the same Barrels account."
                : "Use your Barrels account. If you don’t have one yet, we make it for you. No password needed."}
            </AuthHeading>
            <NoticeBanner notice={notice} />
          </>
        }
        newsletter={!reauthenticating}
        options={
          <>
            <OrDivider />
            <GoogleSignInLink agreement={false} returnTo={returnTo} />
            <MoreWaysToSignIn
              passkey={
                <PasskeySignIn
                  askWhenSignedIn={askWhenSignedIn}
                  returnTo={returnTo}
                />
              }
              passwordHref={passwordHref}
            />
            {/* One agreement line for every button, not one above each (audit, 15 Dec 2026). */}
            <AgreementLine />
            <PublicWarningsLink app={requestedApp} />
          </>
        }
        passwordHref={passwordHref}
        returnTo={returnTo}
      />
    </AuthShell>
  );
}

/**
 * A sign-in action found a session, or this step was confirmed for another
 * account: ask who it is instead of going on.
 */
function asksWho(
  signedIn: string,
  account: string | null,
  ask: string | null
): boolean {
  return ask === "1" || (account !== null && account !== signedIn);
}

/**
 * Where a signed-in visitor goes on to. It names their account when a step before
 * this one confirmed it, or when the app opens without asking who it is. Without
 * that confirmation an address made for another account keeps its id: /continue
 * then asks who is signing in.
 */
function onwardPath(
  signedIn: string,
  confirmed: string | null,
  returnTo: Route | null
): Route | null {
  const handoff = handoffRequestFromReturnTo(returnTo);
  const opensSilently = handoff !== null && !asksContinueAs(handoff);
  const named =
    confirmed || (opensSilently && accountOfReturn(returnTo) === null);
  return named ? returnForAccount(returnTo, signedIn) : returnTo;
}

export default async function Home({ searchParams }: PageProps) {
  noStore();

  const params = await searchParams;
  const returnTo = getSafeReturnTo(readQueryParam(params.returnTo));
  // A sign-in on its way to /continue is for the app that request names, so the
  // page names that app, whatever `?app=` says.
  const handoffApp = handoffRequestFromReturnTo(returnTo)?.app ?? null;
  const requestedApp =
    handoffApp ?? getRequestedAppName(readQueryParam(params.app), returnTo);
  const { pageError, sessionData } =
    readQueryParam(params.reauth) === "1"
      ? { pageError: null, sessionData: null }
      : await loadSessionState();

  const account = readQueryParam(params.account);
  if (
    sessionData &&
    asksWho(sessionData.user.id, account, readQueryParam(params.ask))
  ) {
    const { user } = sessionData;
    return (
      <WhoIsSigningIn
        account={user.id}
        name={user.full_name.trim() || user.email}
        returnTo={returnTo}
      />
    );
  }

  // A new Terms or Privacy Notice version shows the one "Agree" screen first (#3419).
  if (sessionData) {
    const destination = onwardPath(sessionData.user.id, account, returnTo);
    const agree = await agreeDestination(sessionData.access_token, destination);
    if (agree) redirect(agree);
    if (destination) redirect(destination);
  }

  // The signed-in home is the account app (ADR-0057), opened for this account. Without a
  // known account host the sign-in form stays, so the visitor is never sent to a guessed
  // URL.
  const accountHome = sessionData
    ? accountPageUrlFor(sessionData.user.id, "/")
    : null;
  if (accountHome) {
    redirect(accountHome as Route);
  }

  const appLabel = getAppDisplayName(requestedApp);
  // A Barrels app with an icon shows it and a row of the other Barrels apps (#3754).
  const iconKey = frontDoorKey(requestedApp);
  const notice = signedOutNotice(
    pageError,
    readQueryParam(params.session),
    readQueryParam(params.notice)
  );
  // One order everywhere: the emailed code first, and a password only when it is
  // asked for, also on a reauthentication step (owner decision 27 Dec 2026).
  const reauthenticating = readQueryParam(params.reauth) === "1";
  const passwordMode = readQueryParam(params.method) === "password";
  const heading = appLabel
    ? `Sign in to ${appLabel}`
    : "Sign in to your account";

  const screen = {
    // With no account home to go to, a signed-in visitor stays on this form.
    askWhenSignedIn: !(reauthenticating || sessionData),
    iconKey,
    notice,
    requestedApp,
    returnTo,
  };
  if (passwordMode) {
    return (
      <PasswordScreen
        {...screen}
        heading={heading}
        reauthenticating={reauthenticating}
      />
    );
  }

  return (
    <CodeScreen
      {...screen}
      heading={
        reauthenticating
          ? heading
          : await codeScreenHeading(appLabel, handoffApp, iconKey)
      }
      reauthenticating={reauthenticating}
    />
  );
}
