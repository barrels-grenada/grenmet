import type { ObservationSend } from "@barrelsgd/api-client";
import {
  createClient,
  eregisterEmailRegisterObservation,
  eregisterListObservationSends,
  eregisterPublishRegisterObservation,
} from "@barrelsgd/api-client";
import { isOffline, NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

export type SendTarget = "email" | "wis2";

export interface SendController {
  cancel: () => void;
  confirm: () => void;
  confirming: SendTarget | null;
  error: string | null;
  history: ObservationSend[];
  /**
   * The hour is from before sending was switched on: it goes only after the person
   * states that the old system did not send it.
   */
  needsStatement: boolean;
  pending: SendTarget | null;
  /** The target was already sent; confirming again resends. */
  repeat: boolean;
  request: (target: SendTarget) => void;
  setStated: (stated: boolean) => void;
  /** The person ticked the statement for the hour now on the form. */
  stated: boolean;
}

const POLL_MS = 10_000;

// The generated call takes no custom headers, so the timer's poll goes through a client
// of its own that marks every request as background (#2915). Same-origin /api proxy.
export const backgroundClient = createClient({
  baseURL: "",
  credentials: "same-origin",
  throwOnError: false,
});
backgroundClient.interceptors.request.use((request) => ({
  ...request,
  headers: { ...request.headers, "x-background-request": "1" },
}));
const RESEND_HINT = "resend=true";
/** The API queues no WIS2 file twice (ADR-0032), so asking again would have no yes. */
const WIS2_ONCE =
  "Nothing was sent: this hour was already sent or queued. WIS2 takes an hour only once; a change goes out as a correction.";
const NO_ANSWER =
  "No answer came, so this may or may not have been sent. You can press again: nothing goes out twice unless you confirm it.";

export function utcClock(iso: string): string {
  const stamp = iso.endsWith("Z") ? iso : `${iso}Z`;
  return `${new Date(stamp).toISOString().slice(11, 16)}Z`;
}

function latest(sends: ObservationSend[], target: SendTarget) {
  return sends.find((send) => send.target === target);
}

/** "Emailed 12:03Z to 3 · Queued for WIS2 12:03Z"; empty when nothing was sent. */
export function describeSends(sends: ObservationSend[]): string {
  const parts: string[] = [];
  const email = latest(sends, "email");
  if (email) {
    const to = `to ${email.recipients ?? 0}`;
    if (email.status === "sent") {
      parts.push(`Emailed ${utcClock(email.sent_at ?? email.queued_at)} ${to}`);
    } else if (email.status === "queued") {
      parts.push(`Email queued ${utcClock(email.queued_at)} ${to}`);
    } else {
      parts.push(`Email failed ${utcClock(email.queued_at)}`);
    }
  }
  const wis2 = latest(sends, "wis2");
  if (wis2) {
    if (wis2.status === "sent") {
      parts.push(`Sent to WIS2 ${utcClock(wis2.sent_at ?? wis2.queued_at)}`);
    } else if (wis2.status === "queued") {
      parts.push(`Queued for WIS2 ${utcClock(wis2.queued_at)}`);
    } else {
      parts.push(`WIS2 failed ${utcClock(wis2.queued_at)}`);
    }
  }
  return parts.join(" · ");
}

/**
 * Why the latest send to a target failed. Only each target's latest send counts:
 * an email that failed before a later email went through is not a failure now.
 */
export function failedReason(sends: ObservationSend[]): string | null {
  for (const target of ["email", "wis2"] as const) {
    const send = latest(sends, target);
    if (send?.status === "failed" && send.last_error) return send.last_error;
  }
  return null;
}

function isBeforeSendingOn(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "before_sending_on" in error &&
      error.before_sending_on === true
  );
}

/** Why the API refused a send; null when no clear answer came, so it may have arrived. */
function refusal(error: unknown, status: number | undefined): string | null {
  if (status !== undefined && status >= 500) return null;
  if (error && typeof error === "object" && "detail" in error) {
    const { detail } = error as { detail: unknown };
    if (typeof detail === "string") return detail;
  }
  if (status === 403) return "You do not have permission to send observations.";
  if (status === undefined) return null;
  return "The observation could not be sent. Try again.";
}

/**
 * Email and WIS2 actions for the observation on the form. `approvedId` gives the
 * id of the approved observation that holds exactly these values, or null; a send
 * never saves anything. `hour` is the hour on the form: a statement made for one
 * hour never counts for another.
 */
export function useObservationSends(
  approvedId: () => string | null,
  hour: string
): SendController & {
  observationId: string | null;
  /** Forget the observation followed so far: a new one is being keyed. */
  reset: () => void;
  track: (id: string) => Promise<ObservationSend[] | null>;
} {
  const [observationId, setObservationId] = useState<string | null>(null);
  // The sends found, with the observation they belong to: an answer that comes late
  // never shows under another observation.
  const [found, setFound] = useState<{
    id: string;
    sends: ObservationSend[];
  } | null>(null);
  const history = found && found.id === observationId ? found.sends : [];
  const [confirming, setConfirming] = useState<SendTarget | null>(null);
  const [repeat, setRepeat] = useState(false);
  const [statement, setStatement] = useState<{
    hour: string;
    stated: boolean;
  } | null>(null);
  const needsStatement = statement !== null && statement.hour === hour;
  const stated = needsStatement && statement.stated;
  const [pending, setPending] = useState<SendTarget | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Answers can come in another order than they were asked: an older one is not shown.
  const asked = useRef(0);
  const shown = useRef(0);

  // `background` marks the timer's own poll, which nobody asked for, so it does not
  // count as activity for the session's idle timeout (#2915).
  const refresh = useCallback(async (id: string, background = false) => {
    asked.current += 1;
    const turn = asked.current;
    const result = await eregisterListObservationSends({
      ...(background ? { client: backgroundClient } : {}),
      path: { observation_id: id },
      throwOnError: false,
    });
    if (result.data && turn > shown.current) {
      shown.current = turn;
      setFound({ id, sends: result.data.sends });
    }
    return result.data?.sends ?? null;
  }, []);

  /** Follow an observation's sends (after it was approved); null if unreadable. */
  const track = useCallback(
    async (id: string) => {
      setObservationId(id);
      return await refresh(id);
    },
    [refresh]
  );

  const hasQueued = history.some((send) => send.status === "queued");
  useEffect(() => {
    if (!(observationId && hasQueued)) return;
    const timer = setInterval(() => {
      refresh(observationId, true).catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [observationId, hasQueued, refresh]);

  const request = (target: SendTarget) => {
    setError(null);
    setRepeat(false);
    setStatement(null);
    setConfirming(target);
  };

  const cancel = () => {
    setConfirming(null);
    setRepeat(false);
    setStatement(null);
  };

  const reset = () => {
    setObservationId(null);
    setError(null);
    cancel();
  };

  /** The register's own list says whether a send without an answer arrived. */
  const arrived = async (id: string, target: SendTarget) => {
    const known = new Set(history.map((send) => send.id));
    const sends = await refresh(id).catch(() => null);
    return Boolean(
      sends?.some((send) => send.target === target && !known.has(send.id))
    );
  };

  const sendApproved = async (id: string, target: SendTarget) => {
    const send =
      target === "email"
        ? eregisterEmailRegisterObservation
        : eregisterPublishRegisterObservation;
    const result = await send({
      body: { old_system_did_not_send: stated, resend: repeat },
      path: { observation_id: id },
      throwOnError: false,
    }).catch(() => null);
    if (result?.data) {
      const made = result.data;
      cancel();
      const sends = await refresh(id).catch(() => null);
      if (!sends) setFound({ id, sends: [made, ...history] });
      return;
    }
    if (isBeforeSendingOn(result?.error)) {
      setStatement({ hour, stated: false });
      return;
    }
    const reason = refusal(result?.error, result?.response?.status);
    if (reason === null) {
      const sent = await arrived(id, target);
      cancel();
      if (!sent) setError(NO_ANSWER);
      return;
    }
    if (!reason.includes(RESEND_HINT)) {
      cancel();
      setError(reason);
      return;
    }
    // The earlier send stands beside the question, and is known when a repeat gets lost.
    await refresh(id).catch(() => null);
    if (target === "email") {
      setRepeat(true);
      return;
    }
    cancel();
    setError(WIS2_ONCE);
  };

  const confirm = () => {
    if (!confirming || pending || (needsStatement && !stated)) return;
    // The question stays, so that a new press sends it when the signal is back.
    if (isOffline(onlineManager.isOnline())) {
      setError(NOT_SENT);
      return;
    }
    setError(null);
    const id = approvedId();
    if (!id) {
      setConfirming(null);
      setError(
        "Nothing was sent: these values are not approved for this hour. Save and approve them first."
      );
      return;
    }
    setObservationId(id);
    setPending(confirming);
    sendApproved(id, confirming)
      .catch(() => setError(NO_ANSWER))
      .finally(() => setPending(null));
  };

  return {
    cancel,
    confirm,
    confirming,
    error,
    history,
    needsStatement,
    observationId,
    pending,
    repeat,
    request,
    setStated: (next) => setStatement({ hour, stated: next }),
    stated,
    reset,
    track,
  };
}
