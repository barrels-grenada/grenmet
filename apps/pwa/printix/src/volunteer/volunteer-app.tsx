import type { VolunteerSession } from "@barrelsgd/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { browserLocalStorage } from "@/organiser/session";
import { ALERT, BUTTON_SECONDARY, NOTE, PAGE } from "@/organiser/styles";
import { deviceId, takeInvite } from "@/volunteer/invite";
import { wipeVolunteerData } from "@/volunteer/list-store";
import { openVolunteer, type VolunteerProblem } from "@/volunteer/open-api";
import type { Credential } from "@/volunteer/sync-api";
import { VolunteerScanner } from "@/volunteer/volunteer-scanner";

type Phase =
  | { readonly kind: "no-link" }
  | { readonly kind: "opening" }
  | {
      readonly kind: "opened";
      readonly credential: Credential;
      readonly session: VolunteerSession;
    }
  | { readonly kind: "refused"; readonly problem: VolunteerProblem };

const WORDS: Record<VolunteerProblem, { body: string; title: string }> = {
  "other-device": {
    title: "This link is open on another phone",
    body: "A volunteer link works on one phone only. Ask the organiser for a new link for this phone.",
  },
  gone: {
    title: "This link has ended",
    body: "It has expired, been taken back, or the event is over. Ask the organiser for a new link if you still need to help.",
  },
  "bad-link": {
    title: "This is not a volunteer link",
    body: "Open the link exactly as the organiser sent it. If it keeps failing, ask them for a new one.",
  },
  "rate-limited": {
    title: "Too many people are opening links",
    body: "Wait a minute and try again.",
  },
  "no-signal": {
    title: "No signal",
    body: "Your link is saved on this phone. Move to a place with signal and try again.",
  },
  failed: {
    title: "Something went wrong",
    body: "Try again in a moment. If it keeps failing, tell the organiser.",
  },
};

interface VolunteerAppProps {
  /** The API origin (VITE_API_URL). Empty means the build is not connected. */
  readonly apiOrigin: string;
}

/**
 * The volunteer screen at /volunteer#invite=<secret>. No account: the secret
 * and this phone's device id go to the API in headers. The secret is taken out
 * of the address at once and is never shown, logged or reported.
 */
export function VolunteerApp({ apiOrigin }: VolunteerAppProps) {
  const secret = useRef<string | null>(null);
  const started = useRef(false);
  const [phase, setPhase] = useState<Phase>({ kind: "opening" });

  const open = useCallback(async () => {
    const held = secret.current;
    if (held === null) {
      setPhase({ kind: "no-link" });
      return;
    }
    setPhase({ kind: "opening" });
    const storage = browserLocalStorage();
    const device = deviceId(storage);
    const outcome = await openVolunteer(apiOrigin, held, device);
    if (outcome.ok) {
      setPhase({
        kind: "opened",
        session: outcome.session,
        credential: { apiOrigin, device, secret: held },
      });
      return;
    }
    // A link that is spent or useless is forgotten. Another phone's link, no
    // signal and busy servers keep it so a retry can work.
    if (outcome.problem === "gone" || outcome.problem === "bad-link") {
      wipeVolunteerData(storage);
      secret.current = null;
    }
    setPhase({ kind: "refused", problem: outcome.problem });
  }, [apiOrigin]);

  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    secret.current = takeInvite(browserLocalStorage(), window.location, (url) =>
      window.history.replaceState(null, "", url)
    );
    open();
  }, [open]);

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

  function stopped(problem: "gone" | "other-device") {
    if (problem === "gone") {
      wipeVolunteerData(browserLocalStorage());
      secret.current = null;
    }
    setPhase({ kind: "refused", problem });
  }

  function forget() {
    wipeVolunteerData(browserLocalStorage());
    secret.current = null;
    setPhase({ kind: "no-link" });
  }

  return (
    <main className={PAGE}>
      <Heading />
      <Body onRetry={open} onStopped={stopped} phase={phase} />
      {phase.kind === "no-link" || phase.kind === "opening" ? null : (
        <button className={BUTTON_SECONDARY} onClick={forget} type="button">
          Forget this link
        </button>
      )}
    </main>
  );
}

function Heading() {
  return (
    <h1 className="text-2xl font-semibold tracking-tight">Volunteer link</h1>
  );
}

function Body({
  phase,
  onRetry,
  onStopped,
}: {
  readonly phase: Phase;
  readonly onRetry: () => void;
  readonly onStopped: (problem: "gone" | "other-device") => void;
}) {
  switch (phase.kind) {
    case "no-link":
      return (
        <p className={NOTE} role="status">
          This page needs a volunteer link from an organiser. Open the link they
          sent you.
        </p>
      );
    case "opening":
      return (
        <p className={NOTE} role="status">
          Opening your link…
        </p>
      );
    case "opened":
      return (
        <VolunteerScanner
          credential={phase.credential}
          onStopped={onStopped}
          session={phase.session}
        />
      );
    case "refused": {
      const words = WORDS[phase.problem];
      const retry =
        phase.problem === "no-signal" ||
        phase.problem === "rate-limited" ||
        phase.problem === "failed";
      return (
        <section className="flex flex-col gap-3">
          <p className={ALERT} role="alert">
            {words.title}
          </p>
          <p className={NOTE}>{words.body}</p>
          {retry ? (
            <button
              className={BUTTON_SECONDARY}
              onClick={onRetry}
              type="button"
            >
              Try again
            </button>
          ) : null}
        </section>
      );
    }
    default:
      return null;
  }
}
