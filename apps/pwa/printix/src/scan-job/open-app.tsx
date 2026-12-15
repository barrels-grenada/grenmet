import type { ScanJobOpened } from "@barrelsgd/api-client";
import { startSignIn } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { problemMessage } from "@/organiser/errors";
import {
  browserLocalStorage,
  browserSessionStorage,
  OrganiserSession,
} from "@/organiser/session";
import { ORGANISER_APP, returnAddress } from "@/organiser/sign-in";
import {
  ALERT,
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  NOTE,
  PAGE,
} from "@/organiser/styles";
import { dropGrant, takeGrant } from "@/scan-job/grant";
import { type RedeemProblem, redeemGrant } from "@/scan-job/redeem-api";

type Phase =
  | { readonly kind: "no-link" }
  | { readonly kind: "signed-out"; readonly notice: string | null }
  | { readonly kind: "opening" }
  | { readonly kind: "opened"; readonly job: ScanJobOpened }
  | { readonly kind: "refused"; readonly problem: RedeemProblem };

const WORDS = {
  gone: {
    title: "This link has expired or was already used",
    body: "A Scan link works once and only for a few minutes. Ask the organiser to open Scan again from their event and send you the new link.",
  },
  "not-allowed": {
    title: "This account cannot open this job",
    body: "The job belongs to another organisation, or this account has no door-scanning role there. Sign out and sign in with the account the organiser added, or ask them to give you the door-scanning role.",
  },
  "bad-link": {
    title: "This is not a Scan link",
    body: "Open the link exactly as the organiser sent it. If it keeps failing, ask them for a new one.",
  },
} as const;

interface OpenAppProps {
  /** The API origin (VITE_API_URL). Empty means the build is not connected. */
  readonly apiOrigin: string;
  /** The sign-in site's origin (VITE_AUTH_URL). */
  readonly authOrigin: string;
  /** Moves the browser to another address; tests replace it. */
  readonly navigate?: (url: string) => void;
}

/**
 * The grant-link screen at /open#grant=<token>: sign in through auth.barrels.gd
 * if needed, redeem the link once, then show the opened job. Every refusal has its own
 * sentence and none shows the token.
 */
export function OpenApp({
  apiOrigin,
  authOrigin,
  navigate = (url: string) => window.location.assign(url),
}: OpenAppProps) {
  if (!apiOrigin) {
    return (
      <main className={PAGE}>
        <Heading />
        <p className={ALERT} role="alert">
          Scan is not connected to its server, so this link cannot be opened.
          Ask Barrels to fix the scanner.
        </p>
      </main>
    );
  }
  return (
    <ConnectedOpen
      apiOrigin={apiOrigin}
      authOrigin={authOrigin}
      navigate={navigate}
    />
  );
}

function Heading() {
  return (
    <h1 className="text-2xl font-semibold tracking-tight">Open a Scan job</h1>
  );
}

function ConnectedOpen({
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
  const token = useRef<string | null>(null);
  const started = useRef(false);
  const [phase, setPhase] = useState<Phase>({ kind: "opening" });

  const open = useCallback(async () => {
    const held = token.current;
    if (held === null) {
      setPhase({ kind: "no-link" });
      return;
    }
    setPhase({ kind: "opening" });
    const outcome = await redeemGrant(session, held);
    if (outcome.ok) {
      dropGrant(browserSessionStorage());
      token.current = null;
      setPhase({ kind: "opened", job: outcome.job });
      return;
    }
    const { problem } = outcome;
    // The link is spent or useless on a refusal about the link itself. A refusal
    // about the account keeps it, so another account may still open it.
    if (problem.kind === "gone" || problem.kind === "bad-link") {
      dropGrant(browserSessionStorage());
      token.current = null;
    }
    if (problem.kind === "other" && problem.problem.kind === "session-ended") {
      setPhase({
        kind: "signed-out",
        notice: problemMessage(problem.problem),
      });
      return;
    }
    setPhase({ kind: "refused", problem });
  }, [session]);

  // Once per page load (React may run effects twice in development): read the
  // link, clear the address, then redeem if this tab is signed in.
  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    token.current = takeGrant(browserSessionStorage(), window.location, (url) =>
      window.history.replaceState(null, "", url)
    );
    if (token.current === null) {
      setPhase({ kind: "no-link" });
    } else if (session.hasSession()) {
      open();
    } else {
      setPhase({ kind: "signed-out", notice: null });
    }
  }, [session, open]);

  useEffect(
    () =>
      session.onEnded(() =>
        setPhase({
          kind: "signed-out",
          notice: problemMessage({ kind: "session-ended" }),
        })
      ),
    [session]
  );

  async function beginSignIn() {
    const attempt = browserSessionStorage();
    if (!attempt) {
      throw new Error("No storage for the sign-in attempt");
    }
    // The registry lists /organiser as the one return address; the grant waits in
    // this tab's sessionStorage and the organiser screen sends the person back here.
    await startSignIn(
      {
        app: ORGANISER_APP,
        authUrl: authOrigin,
        freshCredential: session.needsFreshCredential(),
        redirectUri: returnAddress(),
      },
      attempt,
      navigate
    );
  }

  async function signOut() {
    await session.signOut();
    setPhase({ kind: "signed-out", notice: null });
  }

  return (
    <main className={PAGE}>
      <Heading />
      <Body
        onRetry={() => {
          open();
        }}
        onSignOut={() => {
          signOut();
        }}
        onStartSignIn={beginSignIn}
        phase={phase}
      />
    </main>
  );
}

function Body({
  phase,
  onStartSignIn,
  onRetry,
  onSignOut,
}: {
  readonly phase: Phase;
  readonly onStartSignIn: () => Promise<void>;
  readonly onRetry: () => void;
  readonly onSignOut: () => void;
}) {
  switch (phase.kind) {
    case "no-link":
      return (
        <p className={NOTE} role="status">
          This page needs a Scan link from an organiser. Ask them to open Scan
          from their event in Barrels Events and use the link they get.
        </p>
      );
    case "opening":
      return (
        <p className={NOTE} role="status">
          Opening the job…
        </p>
      );
    case "opened":
      return (
        <section className="flex flex-col gap-2" role="status">
          <p className="text-lg font-semibold break-words">
            {phase.job.event_title}
          </p>
          <p className={NOTE}>
            Scan job open. This phone can now check tickets for this event.
          </p>
        </section>
      );
    case "signed-out":
      return <SignInPrompt notice={phase.notice} onStart={onStartSignIn} />;
    case "refused":
      return (
        <Refusal
          onRetry={onRetry}
          onSignOut={onSignOut}
          problem={phase.problem}
        />
      );
    default:
      return null;
  }
}

function SignInPrompt({
  notice,
  onStart,
}: {
  readonly notice: string | null;
  readonly onStart: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [broken, setBroken] = useState(false);
  async function start() {
    setBusy(true);
    setBroken(false);
    try {
      await onStart();
    } catch {
      setBroken(true);
      setBusy(false);
    }
  }
  return (
    <>
      <p className="text-px-muted text-base">
        Sign in with your Barrels account to open this job. You will come back
        here when you are done.
      </p>
      {notice ? (
        <p className={NOTE} role="status">
          {notice}
        </p>
      ) : null}
      {broken ? (
        <p className={ALERT} role="alert">
          This browser cannot start the sign-in. Update it and try again.
        </p>
      ) : null}
      <button
        className={BUTTON_PRIMARY}
        disabled={busy}
        onClick={() => {
          start();
        }}
        type="button"
      >
        {busy ? "Opening…" : "Sign in with Barrels"}
      </button>
    </>
  );
}

function Refusal({
  problem,
  onRetry,
  onSignOut,
}: {
  readonly problem: RedeemProblem;
  readonly onRetry: () => void;
  readonly onSignOut: () => void;
}) {
  if (problem.kind === "other") {
    return (
      <>
        <p className={ALERT} role="alert">
          {problemMessage(problem.problem)}
        </p>
        <button className={BUTTON_PRIMARY} onClick={onRetry} type="button">
          Try again
        </button>
      </>
    );
  }
  const words = WORDS[problem.kind];
  return (
    <>
      <section className="flex flex-col gap-2" role="alert">
        <p className={ALERT}>{words.title}</p>
        <p className="text-base">{words.body}</p>
      </section>
      {problem.kind === "not-allowed" ? (
        <button className={BUTTON_SECONDARY} onClick={onSignOut} type="button">
          Sign out
        </button>
      ) : null}
    </>
  );
}
