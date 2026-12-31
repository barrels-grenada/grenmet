"use client";

import type {
  RequestDecision,
  RequestState,
  RequestStatusPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import { useEffect, useRef, useState } from "react";
import { RequestFieldInput } from "@/components/request-field";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";
import type { RequestField } from "@/lib/request-kinds";
import { formatDay } from "@/lib/requests";
import { lookUpRequest } from "@/lib/requests-api";

const STATE_TEXT: Record<RequestState, string> = {
  new: "We received your request",
  in_progress: "We are working on your request",
  waiting_for_sender: "We are waiting for your answer. Please check your email",
  done: "Your request is done",
  declined: "Your request was declined",
};

const DECISION_TEXT: Record<RequestDecision, string> = {
  approved: "Your request was approved",
  declined: STATE_TEXT.declined,
  done: STATE_TEXT.done,
};

const REFERENCE: RequestField = {
  name: "reference",
  label: "Reference",
  type: "text",
  required: true,
  hint: "It starts with REQ.",
  problem: "Enter your reference.",
};

const EMAIL: RequestField = {
  name: "email",
  label: "Email you used",
  type: "email",
  required: true,
  problem: "Enter the email address you used on the form.",
};

export function RequestStatus() {
  const [found, setFound] = useState<RequestStatusPublic | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [missing, setMissing] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  // Before the page is ready the browser itself would send the form.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  // Counts changes of the two answers, so a late reply never sits beside new ones.
  const edits = useRef(0);

  function handleChange() {
    edits.current += 1;
    setFound(null);
    setMessage(null);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const reference = String(data.get("reference") ?? "").trim();
    const email = String(data.get("email") ?? "").trim();
    setFound(null);
    setMessage(null);
    const wrong = [
      ...(reference ? [] : ["reference"]),
      ...(email.includes("@") ? [] : ["email"]),
    ];
    setMissing(wrong);
    if (wrong.length > 0) {
      form.querySelector<HTMLElement>(`#request-${wrong[0]}`)?.focus();
      return;
    }
    setBusy(true);
    const asked = edits.current;
    try {
      const result = await lookUpRequest(env.NEXT_PUBLIC_API_URL, {
        reference,
        email,
        turnstile_token: turnstileToken ?? undefined,
      });
      if (asked !== edits.current) {
        return;
      }
      if (result.ok) {
        setFound(result.data);
      } else {
        setMessage(result.message);
      }
    } catch (error) {
      reportError(error, "mbia-request-status");
      setMessage("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
      setTurnstileReset((n) => n + 1);
    }
  }

  return (
    <form
      className="space-y-5"
      method="post"
      noValidate
      onChange={handleChange}
      onSubmit={handleSubmit}
    >
      {[REFERENCE, EMAIL].map((field) => (
        <RequestFieldInput
          field={field}
          key={field.name}
          problem={missing.includes(field.name) ? field.problem : undefined}
        />
      ))}
      <Turnstile
        onToken={setTurnstileToken}
        resetKey={turnstileReset}
        siteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
      />
      <Button
        className="bg-gaa-green hover:bg-gaa-deep min-h-13 px-6 pt-0.5 text-[17px] font-extrabold text-white"
        disabled={busy || !ready}
        type="submit"
      >
        {busy ? "Looking…" : "Look up"}
      </Button>
      {message ? (
        <p className="text-gaa-status-cancelled font-medium" role="alert">
          {message}
        </p>
      ) : null}
      {found ? (
        <p
          className="bg-gaa-mist text-gaa-ink rounded-[10px] p-4"
          role="status"
        >
          <span className="font-semibold">
            {found.decision
              ? DECISION_TEXT[found.decision]
              : STATE_TEXT[found.state]}
            .
          </span>{" "}
          <span className="block">
            Since {formatDay(found.state_changed_at)}
          </span>
        </p>
      ) : null}
    </form>
  );
}
