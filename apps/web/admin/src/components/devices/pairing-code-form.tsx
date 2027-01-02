"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { unstable_rethrow } from "next/navigation";
import type { FormEvent } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createPairingCodeAction } from "@/app/(console)/devices/actions";
import { StepUpForm } from "@/components/step-up-form";
import type { PairingResult } from "@/lib/push-agents";
import {
  EXPIRY_CHOICES,
  LABEL_MAX,
  OTHER_USE,
  PAIRING_CODE_CANCELLED,
  STATION_USE,
} from "@/lib/push-agents";

const TARGET = "pointer-coarse:min-h-11";

type Made = Extract<PairingResult, { status: "created" }> & {
  /** When the code stops working, on this browser's clock. */
  deadline: number;
};
type Outcome = Made | Exclude<PairingResult, { status: "created" }>;

const subscribeNever = () => () => undefined;

/** False in the server's HTML and until React has attached the handlers. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false
  );
}

/**
 * The code, once. It lives in this component's memory only and leaves the page
 * when it is closed, when it expires or when the person moves away.
 */
function CodePanel({
  made,
  onClose,
  onExpire,
}: {
  made: Made;
  onClose: () => void;
  /** `hadFocus`: the panel held the focus, which leaves with it. */
  onExpire: (hadFocus: boolean) => void;
}) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    panel.current?.focus();
  }, []);

  useEffect(() => {
    function expireNow() {
      onExpire(panel.current?.contains(document.activeElement) ?? false);
    }
    const timer = window.setTimeout(
      expireNow,
      Math.max(0, made.deadline - Date.now())
    );
    // A sleeping laptop stalls timers: check again when the page is looked at.
    function check() {
      if (Date.now() >= made.deadline) expireNow();
    }
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [made, onExpire]);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(made.code);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <section
      aria-labelledby="code-heading"
      className="bg-muted/40 focus-visible:ring-ring max-w-2xl space-y-3 rounded-lg border p-4 outline-none focus-visible:ring-2"
      ref={panel}
      tabIndex={-1}
    >
      <h3 className="font-medium wrap-anywhere" id="code-heading">
        Pairing code for {made.label}
      </h3>
      <p className="text-sm">
        Copy it now: it is not shown again. It works once, until{" "}
        {made.expiresText}.
      </p>
      <p className="text-sm wrap-anywhere">
        {made.station
          ? `It is for the readings of station ${made.station} only.`
          : "It is for a device that only reports contact. A weather station cannot use it."}
      </p>
      <p className="bg-background rounded-md border px-3 py-2 font-mono text-sm break-all select-all">
        {made.code}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button className={TARGET} onClick={copyCode} type="button">
          {copy === "copied" ? "Copied" : "Copy code"}
        </Button>
        <Button
          className={TARGET}
          onClick={onClose}
          type="button"
          variant="outline"
        >
          Done, hide the code
        </Button>
      </div>
      <p className="text-sm" role="status">
        {copy === "copied" ? "The code is on your clipboard." : null}
        {copy === "failed"
          ? "Problem: the code could not be copied. Select it and copy it yourself."
          : null}
      </p>
    </section>
  );
}

export function PairingCodeForm({
  organisationId,
}: {
  organisationId: string;
}) {
  const [result, setResult] = useState<Outcome | null>(null);
  const [expired, setExpired] = useState<"no" | "yes" | "focus">("no");
  const expiredMessage = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState(false);
  // Set before React re-renders, so a double click sends one request.
  const busy = useRef(false);
  const labelInput = useRef<HTMLInputElement>(null);
  const hydrated = useHydrated();
  const [closed, setClosed] = useState(0);
  const [use, setUse] = useState("");

  // Back to the form after the panel closes: put focus where the next step is.
  useEffect(() => {
    if (closed > 0) labelInput.current?.focus();
  }, [closed]);

  const [expire] = useState(() => (hadFocus: boolean) => {
    setResult(null);
    setExpired(hadFocus ? "focus" : "yes");
  });

  useEffect(() => {
    if (expired === "focus") expiredMessage.current?.focus();
  }, [expired]);

  // Leaving the page, or coming back to it from the back/forward cache, drops an
  // open code. `flushSync`: it must be out of the page before the browser keeps it.
  useEffect(() => {
    function drop() {
      flushSync(() => {
        setResult((current) =>
          current?.status === "created" ? null : current
        );
      });
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) drop();
    }
    function cancelled(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const id: unknown = event.detail;
      setResult((current) =>
        current?.status === "created" && current.id === id ? null : current
      );
    }
    window.addEventListener("pagehide", drop);
    window.addEventListener("pageshow", restored);
    window.addEventListener(PAIRING_CODE_CANCELLED, cancelled);
    return () => {
      window.removeEventListener("pagehide", drop);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener(PAIRING_CODE_CANCELLED, cancelled);
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setExpired("no");
    const data = new FormData(event.currentTarget);
    // Counted from before the request, so a slow answer only shortens it: the
    // API's expiry is never earlier than this, whatever this clock says.
    const sentAt = Date.now();
    try {
      const answer = await createPairingCodeAction(data);
      if (answer.status !== "created") {
        setResult(answer);
      } else if (Date.now() >= sentAt + answer.lifetimeMs) {
        expire(false);
      } else {
        setResult({ ...answer, deadline: sentAt + answer.lifetimeMs });
      }
    } catch (error) {
      // A redirect to sign in must still happen.
      unstable_rethrow(error);
      setResult({
        status: "refused",
        message:
          "No answer from the server, so no code is shown. Try again; an unused code expires on its own.",
      });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (result?.status === "created") {
    return (
      <CodePanel
        made={result}
        onClose={() => {
          setResult(null);
          setClosed((count) => count + 1);
        }}
        onExpire={expire}
      />
    );
  }

  return (
    <div className="space-y-3">
      {expired === "no" ? null : (
        <p
          className="focus-visible:ring-ring rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-2"
          ref={expiredMessage}
          role="alert"
          tabIndex={-1}
        >
          That pairing code has expired. Make a new one.
        </p>
      )}
      <form
        className="flex flex-wrap items-end gap-3"
        method="post"
        onSubmit={submit}
      >
        <input name="organisation_id" type="hidden" value={organisationId} />
        <div className="grid w-full gap-1 sm:w-80">
          <Label htmlFor="device-label">What the device is</Label>
          <Input
            aria-describedby="device-label-hint"
            id="device-label"
            maxLength={LABEL_MAX}
            name="label"
            ref={labelInput}
            required
          />
        </div>
        <div className="grid w-full gap-1 sm:w-64">
          <Label htmlFor="device-use">What it sends</Label>
          <NativeSelect
            id="device-use"
            name="use"
            onChange={(event) => setUse(event.target.value)}
            required
            value={use}
          >
            <option disabled value="">
              Choose
            </option>
            <option value={STATION_USE}>Weather station readings</option>
            <option value={OTHER_USE}>Only that it is in contact</option>
          </NativeSelect>
        </div>
        {use === STATION_USE ? (
          <div className="grid w-full gap-1 sm:w-48">
            <Label htmlFor="device-station">Station number</Label>
            <Input
              aria-describedby="device-station-hint"
              autoCapitalize="none"
              autoComplete="off"
              id="device-station"
              name="station"
              pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}"
              required
              spellCheck={false}
              title="Letters, digits, dots, hyphens and underscores, at most 64"
            />
          </div>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor="code-minutes">Code works for</Label>
          <NativeSelect id="code-minutes" name="minutes">
            {EXPIRY_CHOICES.map((choice) => (
              <option key={choice.minutes} value={choice.minutes}>
                {choice.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button
          className={TARGET}
          disabled={!hydrated || pending}
          type="submit"
        >
          {pending ? "Making code…" : "Make pairing code"}
        </Button>
      </form>
      <p className="text-muted-foreground text-sm" id="device-label-hint">
        For example: Terminal 1, arrivals hall. Making a code needs your
        authenticator or passkey.
      </p>
      {use === STATION_USE ? (
        <p className="text-muted-foreground text-sm" id="device-station-hint">
          The station's number in the station register. It cannot be changed
          after pairing.
        </p>
      ) : null}
      <noscript>
        <p className="text-sm">Making a code needs JavaScript.</p>
      </noscript>
      {result?.status === "refused" ? (
        <p className="text-destructive text-sm" role="alert">
          {result.message}
        </p>
      ) : null}
      {result?.status === "step-up" ? <StepUpForm attempt={result} /> : null}
    </div>
  );
}
