"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useEffect, useId, useState } from "react";
import type { ConfirmResult } from "@/app/studio/[orgSlug]/settings/confirm-actions";
import {
  confirmItsYouAction,
  confirmNeedsAction,
  sendConfirmCodeAction,
} from "@/app/studio/[orgSlug]/settings/confirm-actions";

/**
 * "Confirm it's you" (#3618), inline under a refused payment-setting save: the
 * password (or a 6-digit code emailed to an account with none), plus the
 * authenticator code when two-step is on. It sits inside the settings form, so
 * it has no `<form>` and its inputs have no names: the settings save never
 * carries them. Once the API accepts the proof, `onConfirmed` saves again.
 */
export function StudioConfirmItsYou({
  onConfirmed,
}: {
  readonly onConfirmed: () => void;
}) {
  const id = useId();
  const [needs, setNeeds] = useState<{
    hasPassword: boolean;
    twoStep: boolean;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    confirmNeedsAction()
      .then((result) => {
        if (!live) {
          return;
        }
        if (result.ok) {
          setNeeds({
            hasPassword: result.hasPassword,
            twoStep: result.twoStep,
          });
        } else {
          setError(result.message);
        }
      })
      .catch(() => {
        if (live) {
          setError("We could not check that. Try again in a moment.");
        }
      });
    return () => {
      live = false;
    };
  }, []);

  async function run(task: () => Promise<ConfirmResult>, onOk: () => void) {
    setBusy(true);
    setError("");
    try {
      const result = await task();
      if (result.ok) {
        onOk();
      } else {
        setError(result.message);
      }
    } catch {
      setError("We could not check that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function confirm() {
    const data = new FormData();
    data.set("password", password);
    data.set("email_code", emailCode);
    data.set("code", code);
    // run() shows its own failure and keeps what was typed.
    void run(() => confirmItsYouAction(data), onConfirmed);
  }

  return (
    <section
      aria-label="Confirm it's you"
      className="border-border bg-muted space-y-3 rounded-lg border p-3"
    >
      <div className="space-y-1">
        <h3 className="text-base font-semibold">Confirm it's you</h3>
        <p className="text-muted-foreground">
          You stay signed in. This takes a moment and holds for a few minutes.
        </p>
      </div>
      {error ? (
        <p className="text-destructive font-medium" role="alert">
          {error}
        </p>
      ) : null}
      {needs ? (
        <div className="space-y-3">
          {needs.hasPassword ? (
            <div className="space-y-1">
              <Label htmlFor={`${id}-password`}>Account password</Label>
              <Input
                autoComplete="current-password"
                className="h-11 text-base md:text-sm"
                id={`${id}-password`}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                value={password}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <Button
                disabled={busy}
                onClick={() => run(sendConfirmCodeAction, () => setSent(true))}
                type="button"
                variant="outline"
              >
                {sent ? "Email me another code" : "Email me a code"}
              </Button>
              {sent ? (
                <p className="text-muted-foreground" role="status">
                  We sent a 6-digit code to your email address.
                </p>
              ) : null}
              <Label htmlFor={`${id}-email-code`}>Code we emailed you</Label>
              <Input
                autoComplete="one-time-code"
                className="h-11 text-base md:text-sm"
                id={`${id}-email-code`}
                inputMode="numeric"
                onChange={(event) => setEmailCode(event.target.value)}
                value={emailCode}
              />
            </div>
          )}
          {needs.twoStep ? (
            <div className="space-y-1">
              <Label htmlFor={`${id}-code`}>Authenticator code</Label>
              <Input
                autoComplete="one-time-code"
                className="h-11 text-base md:text-sm"
                id={`${id}-code`}
                inputMode="numeric"
                onChange={(event) => setCode(event.target.value)}
                value={code}
              />
            </div>
          ) : null}
          <Button disabled={busy} onClick={confirm} type="button">
            {busy ? "Checking…" : "Confirm it's you and save"}
          </Button>
        </div>
      ) : null}
      {needs || error ? null : (
        <p className="text-muted-foreground" role="status">
          Checking what we need from you…
        </p>
      )}
    </section>
  );
}
