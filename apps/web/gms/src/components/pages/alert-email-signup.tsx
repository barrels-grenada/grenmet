"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import type { FormState } from "@barrelsgd/ui/lib/form-state";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  isSignupResult,
  parseAlertEmail,
  SIGNUP_RESULTS,
} from "@/lib/alert-signup";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";
import { useHydrated } from "@/lib/use-hydrated";

/** Outcome of the emailed confirm or unsubscribe link, from `?result=`. */
export function AlertSignupResult() {
  const result = useSearchParams().get("result");
  if (!isSignupResult(result)) {
    return null;
  }
  return (
    <p
      className="border-gm-border bg-gm-surface text-body-base text-gm-heading mb-6 rounded border-l-4 px-4 py-3"
      role="status"
    >
      {SIGNUP_RESULTS[result]}
    </p>
  );
}

/**
 * Email sign-up for published weather alerts. FastAPI sends a confirmation
 * email (double opt-in) and answers the same for every address.
 */
export function AlertEmailSignup() {
  const hydrated = useHydrated();
  const [state, setState] = useState<FormState>({ status: "idle" });
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (data.get("consent") !== "on") {
      setState({
        status: "error",
        message: "Please agree to receive weather alerts by email.",
      });
      return;
    }
    const parsed = parseAlertEmail({
      email: String(data.get("email") ?? ""),
      turnstileToken: turnstileToken ?? undefined,
    });
    if (!parsed.success) {
      setState({
        status: "error",
        message:
          parsed.error.issues[0]?.message ?? "Please enter a valid email.",
      });
      return;
    }
    setState({ status: "submitting" });
    try {
      const res = await fetch("/api/alerts/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: parsed.data.email,
          turnstileToken: parsed.data.turnstileToken,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setState({
          status: "error",
          message: body.error ?? "Something went wrong. Please try again.",
        });
        setTurnstileReset((n) => n + 1);
        return;
      }
      form.reset();
      setTurnstileReset((n) => n + 1);
      setState({ status: "success" });
    } catch (error) {
      reportError(error, "gms-alert-email-signup");
      setState({
        status: "error",
        message: "Could not reach the server. Please try again.",
      });
    }
  }

  if (state.status === "success") {
    return (
      <p
        className="border-gm-border bg-gm-surface text-body-base text-gm-heading rounded border-l-4 px-4 py-3"
        role="status"
      >
        Check your email to confirm. We will only send alerts once you click the
        link.
      </p>
    );
  }

  return (
    <form className="max-w-xl space-y-4" noValidate onSubmit={handleSubmit}>
      <div className="space-y-2">
        <Label htmlFor="alert-email">Email address</Label>
        <Input
          autoComplete="email"
          id="alert-email"
          inputMode="email"
          name="email"
          required
          type="email"
        />
      </div>
      <label className="text-body-base flex items-start gap-3">
        <input
          className="accent-primary mt-1 size-5 shrink-0"
          name="consent"
          required
          type="checkbox"
        />
        <span>
          Email me when the Grenada Meteorological Service publishes, updates or
          cancels a weather alert. I can unsubscribe at any time.
        </span>
      </label>
      <Turnstile
        onToken={setTurnstileToken}
        resetKey={turnstileReset}
        siteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
      />
      <Button
        disabled={!hydrated || state.status === "submitting"}
        type="submit"
      >
        {state.status === "submitting" ? "Sending…" : "Email me alerts"}
      </Button>
      <noscript>
        <p className="text-body-sm text-gm-text-secondary">
          This form needs JavaScript. Turn it on in your browser, or contact us
          another way.
        </p>
      </noscript>
      {state.status === "error" && (
        <p className="text-body-base text-destructive font-medium" role="alert">
          {state.message}
        </p>
      )}
    </form>
  );
}
