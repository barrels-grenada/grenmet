import type { ObservationSend } from "@barrelsgd/api-client";
import {
  createClient,
  eregisterEmailRegisterObservation,
  eregisterListObservationSends,
  eregisterPublishRegisterObservation,
} from "@barrelsgd/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PAGE_ACCOUNT_STATUS } from "@/lib/page-account";
import { useAccountClient } from "@/lib/page-account-client";

export type SendTarget = "email" | "wis2";

export interface SendController {
  cancel: () => void;
  confirm: () => void;
  confirming: SendTarget | null;
  error: string | null;
  history: ObservationSend[];
  pending: SendTarget | null;
  /** The target was already sent; confirming again resends. */
  repeat: boolean;
  request: (target: SendTarget) => void;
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

export function utcClock(iso: string): string {
  const stamp = iso.endsWith("Z") ? iso : `${iso}Z`;
  return `${new Date(stamp).toISOString().slice(11, 16)}Z`;
}

function latest(sends: ObservationSend[], target: SendTarget) {
  return sends.find((send) => send.target === target);
}

// Partial email delivery keeps the failed status for retry and sweep behavior.
export function partialEmail(sends: ObservationSend[]): string | null {
  const message = latest(sends, "email")?.last_error;
  return message?.startsWith("Email reached ") ? message : null;
}

/** "Emailed 12:03Z to 3 · Queued for WIS2 12:03Z"; empty when nothing was sent. */
export function describeSends(sends: ObservationSend[]): string {
  const parts: string[] = [];
  const email = latest(sends, "email");
  const partial = partialEmail(sends);
  if (partial) {
    parts.push(partial);
  } else if (email) {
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
    if (target === "email" && partialEmail(sends)) continue;
    const send = latest(sends, target);
    if (send?.status === "failed" && send.last_error) return send.last_error;
  }
  return null;
}

function errorDetail(error: unknown, status: number | undefined): string {
  if (status === PAGE_ACCOUNT_STATUS) {
    return "Not sent: another person is signed in now. The observation was saved. Sign in again in a new tab, then press again.";
  }
  if (error && typeof error === "object" && "detail" in error) {
    const { detail } = error as { detail: unknown };
    if (typeof detail === "string") return detail;
  }
  if (status === 403) return "You do not have permission to send observations.";
  return "The observation could not be sent. Try again.";
}

/**
 * Email and WIS2 actions for the observation being keyed. `ensureSaved`
 * validates and saves the workbook (when it changed) and resolves its id, or
 * null when saving failed, or undefined while the observer decides whether
 * to replace an entry. A replacement needs a new send request.
 */
export function useObservationSends(
  ensureSaved: () => Promise<string | null | undefined>
): SendController & {
  observationId: string | null;
  /** Forget the observation followed so far: a new one is being keyed. */
  reset: () => void;
  track: (id: string) => Promise<ObservationSend[] | null>;
} {
  const client = useAccountClient();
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
    setConfirming(target);
  };

  const cancel = () => {
    setConfirming(null);
    setRepeat(false);
  };

  const reset = () => {
    setObservationId(null);
    setError(null);
    cancel();
  };

  const confirm = () => {
    if (!confirming || pending) return;
    const target = confirming;
    const run = async () => {
      setPending(target);
      setError(null);
      try {
        const id = await ensureSaved();
        if (!id) {
          setConfirming(null);
          if (id === undefined) return;
          setError(
            "Fix the errors above, or check the approval above, then try again. Nothing was sent: the observation is not saved."
          );
          return;
        }
        setObservationId(id);
        const send =
          target === "email"
            ? eregisterEmailRegisterObservation
            : eregisterPublishRegisterObservation;
        const result = await send({
          body: { resend: repeat },
          client,
          path: { observation_id: id },
          throwOnError: false,
        });
        if (result.error || !result.data) {
          const message = errorDetail(result.error, result.response?.status);
          if (message.includes(RESEND_HINT)) {
            setRepeat(true);
            return;
          }
          setConfirming(null);
          setError(message);
          return;
        }
        setConfirming(null);
        setRepeat(false);
        await refresh(id);
      } catch {
        setConfirming(null);
        setError("The observation could not be sent. Try again.");
      } finally {
        setPending(null);
      }
    };
    run().catch(() => undefined);
  };

  return {
    cancel,
    confirm,
    confirming,
    error,
    history,
    observationId,
    pending,
    repeat,
    request,
    reset,
    track,
  };
}
