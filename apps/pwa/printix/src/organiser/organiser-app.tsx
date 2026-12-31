import type {
  TicketingEventPublic,
  TicketingOrganiserOrganisation,
} from "@barrelsgd/api-client";
import { leaveApp } from "@barrelsgd/pwa-kit/lib/back-step";
import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import {
  cleanCallbackUrl,
  PENDING_KEY,
  readCallback,
  startSignIn,
} from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { APP_NAME } from "@/app-name";
import { ChooseOrganisation } from "@/organiser/choose-organisation";
import { CreateEventScreen } from "@/organiser/create-event";
import type { Problem } from "@/organiser/errors";
import { problemMessage } from "@/organiser/errors";
import { EventScreen } from "@/organiser/event-screen";
import { EventsScreen } from "@/organiser/events-screen";
import { OrganiserHeader } from "@/organiser/header";
import { listOrganisations } from "@/organiser/organiser-api";
import type { EndReason } from "@/organiser/session";
import {
  browserLocalStorage,
  browserSessionStorage,
  OrganiserSession,
} from "@/organiser/session";
import {
  ORGANISER_APP,
  redeemSignIn,
  returnAddress,
  signedOutAddress,
} from "@/organiser/sign-in";
import { SignInScreen } from "@/organiser/sign-in-screen";
import { ALERT, PAGE } from "@/organiser/styles";
import { dropGrant, heldGrant } from "@/scan-job/grant";
import { OPEN_PATH } from "@/scan-job/routing";

type View =
  | { readonly kind: "events" }
  | { readonly kind: "create" }
  | { readonly kind: "event"; readonly event: TicketingEventPublic };

type Phase =
  | {
      readonly kind: "signed-out";
      readonly notice: string | null;
      readonly problem?: Problem | null;
    }
  | {
      readonly kind: "choosing";
      readonly organisations: TicketingOrganiserOrganisation[] | null;
      readonly problem: Problem | null;
    }
  | {
      readonly kind: "working";
      readonly organisation: TicketingOrganiserOrganisation;
      readonly organisations: TicketingOrganiserOrganisation[];
      readonly view: View;
    };

const SESSION_ENDED_NOTICE = problemMessage({ kind: "session-ended" });
const DROPPED_NOTICE =
  "You were signed out because the connection dropped. Sign in again.";

const NOT_FINISHED_NOTICE = "That sign-in did not finish. Try again.";

/** A storage that holds nothing: a return is still read and its address cleaned. */
const NO_STORAGE: PendingStorage = {
  getItem: () => null,
  removeItem: () => undefined,
  setItem: () => undefined,
};

/** Whether the address carries a sign-in return (`code` or `error`). */
function hasReturnParams(): boolean {
  const params = new URL(window.location.href).searchParams;
  return params.has("code") || params.has("error");
}

function noticeFor(reason: EndReason): string {
  return reason === "dropped" ? DROPPED_NOTICE : SESSION_ENDED_NOTICE;
}

interface OrganiserAppProps {
  /** The API origin (VITE_API_URL). Empty means the build is not connected. */
  readonly apiOrigin: string;
  /** The sign-in site's origin (VITE_AUTH_URL), where organisers sign in. */
  readonly authOrigin: string;
  /** Moves the browser to another address; tests replace it. */
  readonly navigate?: (url: string) => void;
}

/**
 * The organiser screens at /organiser: sign in, choose an organisation, then
 * its events and each event's counts. Laptop first, and usable on a phone.
 */
export function OrganiserApp({
  apiOrigin,
  authOrigin,
  navigate = (url: string) => window.location.assign(url),
}: OrganiserAppProps) {
  if (!apiOrigin) {
    return (
      <main className={PAGE}>
        <h1 className="text-2xl font-semibold tracking-tight">
          {APP_NAME} organiser
        </h1>
        <p className={ALERT} role="alert">
          The organiser screens are not connected to their server, so nothing
          can be shown or signed in. Ask Barrels to fix the scanner.
        </p>
      </main>
    );
  }
  return (
    <ConnectedOrganiser
      apiOrigin={apiOrigin}
      authOrigin={authOrigin}
      navigate={navigate}
    />
  );
}

/**
 * The first organisation this tab should open: the one it remembers, or the
 * only one there is. Several with none remembered: the picker.
 */
function startingPhase(
  session: OrganiserSession,
  organisations: TicketingOrganiserOrganisation[]
): Phase {
  const remembered = organisations.find(
    (organisation) => organisation.id === session.chosenOrganisation()
  );
  const only = organisations.length === 1 ? organisations[0] : undefined;
  const chosen = remembered ?? only;
  if (!chosen) {
    return { kind: "choosing", organisations, problem: null };
  }
  session.chooseOrganisation(chosen.id);
  return {
    kind: "working",
    organisation: chosen,
    organisations,
    view: { kind: "events" },
  };
}

function ConnectedOrganiser({
  apiOrigin,
  authOrigin,
  navigate,
}: {
  readonly apiOrigin: string;
  readonly authOrigin: string;
  readonly navigate: (url: string) => void;
}) {
  const [session] = useState(
    () =>
      new OrganiserSession({
        origin: apiOrigin,
        storage: browserSessionStorage(),
        flagStorage: browserLocalStorage(),
      })
  );
  const [phase, setPhase] = useState<Phase>(() =>
    session.hasSession()
      ? { kind: "choosing", organisations: null, problem: null }
      : { kind: "signed-out", notice: null }
  );
  const started = useRef(false);

  const enterOrganisations = useCallback(async () => {
    setPhase({ kind: "choosing", organisations: null, problem: null });
    const outcome = await listOrganisations(session);
    if (outcome.ok) {
      setPhase(startingPhase(session, outcome.value));
    } else if (outcome.problem.kind === "session-ended") {
      // The session listener has normally moved the screen already; keep its notice.
      setPhase((current) =>
        current.kind === "signed-out"
          ? current
          : { kind: "signed-out", notice: SESSION_ENDED_NOTICE }
      );
    } else {
      setPhase({
        kind: "choosing",
        organisations: null,
        problem: outcome.problem,
      });
    }
  }, [session]);

  // Start-up, once (React may run effects twice in development). A return from
  // auth.barrels.gd is read first: the address is cleaned inside readCallback,
  // before any request. A reload otherwise keeps the session of this tab: renew it
  // and look up the organisations.
  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    const attempt = browserSessionStorage();
    // A pasted or stale `?code=` or `?error=` while signed in is ignored: the
    // session stays, the address is cleaned, the attempt (if any) is dropped.
    if (session.hasSession() && hasReturnParams()) {
      window.history.replaceState(
        null,
        "",
        cleanCallbackUrl(window.location.href)
      );
      attempt?.removeItem(PENDING_KEY);
      // enterOrganisations never rejects: it puts a failure on the screen.
      void enterOrganisations();
      return;
    }
    const returned = readCallback(
      window.location.href,
      attempt ?? NO_STORAGE,
      (url) => window.history.replaceState(null, "", url)
    );
    if (returned.kind === "code") {
      setPhase({ kind: "choosing", organisations: null, problem: null });
      // redeemSignIn never rejects: a failure is an outcome, shown at sign-in.
      void redeemSignIn(session, apiOrigin, authOrigin, returned).then(
        (outcome) => {
          if (outcome.ok && heldGrant(browserSessionStorage()) !== null) {
            // The person came here from a Scan link: back to it, now signed in.
            leaveApp(OPEN_PATH, navigate);
          } else if (outcome.ok) {
            void enterOrganisations();
          } else {
            setPhase({
              kind: "signed-out",
              notice: null,
              problem: outcome.problem,
            });
          }
        }
      );
    } else if (returned.kind === "invalid") {
      setPhase({ kind: "signed-out", notice: NOT_FINISHED_NOTICE });
    } else if (session.hasSession()) {
      void enterOrganisations();
    }
  }, [session, enterOrganisations, apiOrigin, authOrigin, navigate]);

  async function beginSignIn() {
    const attempt = browserSessionStorage();
    if (!attempt) {
      throw new Error("No storage for the sign-in attempt");
    }
    await startSignIn(
      {
        app: ORGANISER_APP,
        authUrl: authOrigin,
        freshCredential: session.needsFreshCredential(),
        redirectUri: returnAddress(),
      },
      attempt,
      (url) => leaveApp(url, navigate)
    );
  }

  // The server ended the session (a refresh was refused): back to sign-in.
  useEffect(
    () =>
      session.onEnded((reason) =>
        setPhase({ kind: "signed-out", notice: noticeFor(reason) })
      ),
    [session]
  );

  const signOut = useCallback(async () => {
    await session.signOut();
    // A Scan link waiting for this person's sign-in must not outlive their sign-out.
    dropGrant(browserSessionStorage());
    // The screen leaves the signed-in view first, so Back from the next page
    // cannot show the last organiser's events.
    setPhase({ kind: "signed-out", notice: null });
    // Online, go on to auth.barrels.gd, which offers to end this browser's Barrels
    // account session too (ADR-0086). Offline, the fresh-credential flag set by
    // `signOut` makes the next sign-in ask for one.
    if (navigator.onLine) {
      leaveApp(signedOutAddress(authOrigin), navigate);
    }
  }, [session, authOrigin, navigate]);

  const pick = useCallback(
    (
      organisation: TicketingOrganiserOrganisation,
      organisations: TicketingOrganiserOrganisation[]
    ) => {
      session.chooseOrganisation(organisation.id);
      setPhase({
        kind: "working",
        organisation,
        organisations,
        view: { kind: "events" },
      });
    },
    [session]
  );

  const email = session.personEmail();

  if (phase.kind === "signed-out") {
    return (
      <SignInScreen
        notice={phase.notice}
        onStart={beginSignIn}
        problem={phase.problem}
      />
    );
  }

  if (phase.kind === "choosing") {
    return (
      <main className={PAGE}>
        <OrganiserHeader
          email={email}
          onSignOut={() => {
            // A failed logout is reported, and this tab is signed out anyway.
            void signOut();
          }}
          onSwitch={null}
          organisationName={null}
        />
        <ChooseOrganisation
          onPick={(organisation) =>
            pick(organisation, phase.organisations ?? [organisation])
          }
          onRetry={() => {
            void enterOrganisations();
          }}
          organisations={phase.organisations}
          problem={phase.problem}
        />
      </main>
    );
  }

  const { organisation, organisations, view } = phase;
  return (
    <main className={PAGE}>
      <OrganiserHeader
        email={email}
        onSignOut={() => {
          // A failed logout is reported, and this tab is signed out anyway.
          void signOut();
        }}
        onSwitch={
          organisations.length > 1
            ? () =>
                setPhase({
                  kind: "choosing",
                  organisations,
                  problem: null,
                })
            : null
        }
        organisationName={organisation.name}
      />
      {view.kind === "events" ? (
        <EventsScreen
          onCreate={() =>
            setPhase({
              kind: "working",
              organisation,
              organisations,
              view: { kind: "create" },
            })
          }
          onOpen={(event) =>
            setPhase({
              kind: "working",
              organisation,
              organisations,
              view: { kind: "event", event },
            })
          }
          organisation={organisation}
          session={session}
        />
      ) : null}
      {view.kind === "create" ? (
        <CreateEventScreen
          onCancel={() =>
            setPhase({
              kind: "working",
              organisation,
              organisations,
              view: { kind: "events" },
            })
          }
          onCreated={(event) =>
            setPhase({
              kind: "working",
              organisation,
              organisations,
              view: { kind: "event", event },
            })
          }
          organisation={organisation}
          session={session}
        />
      ) : null}
      {view.kind === "event" ? (
        <EventScreen
          event={view.event}
          onBack={() =>
            setPhase({
              kind: "working",
              organisation,
              organisations,
              view: { kind: "events" },
            })
          }
          organisation={organisation}
          session={session}
        />
      ) : null}
    </main>
  );
}
