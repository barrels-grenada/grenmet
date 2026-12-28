"use client";

import type { SenderRequestReceived } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { RequestFieldInput } from "@/components/request-field";
import {
  OtherWay,
  RequestsFailed,
  RequestsLoading,
} from "@/components/request-notices";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";
import type { RequestForm as FormDefinition } from "@/lib/request-kinds";
import { requestFormBySlug } from "@/lib/request-kinds";
import type { Problems } from "@/lib/requests";
import { airportField, parseRequest, SENDER_FIELDS } from "@/lib/requests";
import { loadRequestForms, sendRequest } from "@/lib/requests-api";
import { useRequestForms } from "@/lib/use-request-forms";

function Received({ received }: { received: SenderRequestReceived }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is gone: move the reader to what replaced it.
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="space-y-4">
      <h2
        className="font-display text-gaa-navy text-2xl font-semibold outline-none"
        ref={heading}
        tabIndex={-1}
      >
        We received your request
      </h2>
      <p>Your reference is</p>
      <p className="bg-gaa-mist text-gaa-navy-ink w-fit rounded-xl px-4 py-3 text-xl font-semibold tracking-wide tabular-nums">
        {received.reference}
      </p>
      <p className="text-gaa-muted">
        Please keep it. With this reference and your email address you can{" "}
        <Link
          className="text-gaa-navy font-medium underline underline-offset-4"
          href="/requests#look-up"
        >
          look up the state of your request
        </Link>
        .
      </p>
    </div>
  );
}

function OpenForm({
  airports: initialAirports,
  definition,
  retentionDays,
}: {
  airports: readonly string[];
  definition: FormDefinition;
  retentionDays: number;
}) {
  const [airports, setAirports] = useState(initialAirports);
  const [problems, setProblems] = useState<Problems>({});
  const [message, setMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [received, setReceived] = useState<SenderRequestReceived | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  // One id for each set of answers sent from this page: if the reply gets lost, sending
  // them again gives the first reference instead of a second request.
  const attempts = useRef(new Map<string, string>());

  function read(data: FormData) {
    // Answers that were sent before may be stored, so a day that has passed since
    // then must not stop them.
    const again = parseRequest(definition, airports, data, null);
    return again.ok && attempts.current.has(JSON.stringify(again.body))
      ? again
      : parseRequest(definition, airports, data, new Date());
  }

  async function refreshAirports(messageOnRefusal: string) {
    try {
      const forms = await loadRequestForms(env.NEXT_PUBLIC_API_URL);
      if (!forms?.kinds.includes(definition.kind)) {
        return "This form is not available right now. Your answers are still here.";
      }
      const next = forms.airports;
      if (
        airports.length === next.length &&
        airports.every((airport, i) => airport === next[i])
      ) {
        return messageOnRefusal;
      }
      setAirports(next);
      return next.length
        ? "The airport choices changed. Check the airport and send your request again. Your other answers are still here."
        : "The form no longer asks for an airport. Your other answers are still here. Send your request again.";
    } catch (error) {
      reportError(error, "mbia-request-forms");
      return "We could not check the airport choices. Your answers are still here. Please try again.";
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) {
      return;
    }
    const form = event.currentTarget;
    const parsed = read(new FormData(form));
    if (!parsed.ok) {
      setProblems(parsed.problems);
      setMessage("Please correct the marked answers.");
      const [first] = Object.keys(parsed.problems);
      form.querySelector<HTMLElement>(`#request-${first}`)?.focus();
      return;
    }
    setProblems({});
    setMessage(null);
    setSending(true);
    const answers = JSON.stringify(parsed.body);
    const key = attempts.current.get(answers) ?? crypto.randomUUID();
    attempts.current.set(answers, key);
    try {
      const result = await sendRequest(env.NEXT_PUBLIC_API_URL, {
        ...parsed.body,
        request_key: key,
        // What this page shows: the API never keeps the answers longer.
        retention_days: retentionDays,
        turnstile_token: turnstileToken ?? undefined,
      });
      if (result.ok) {
        setReceived(result.data);
        return;
      }
      setMessage(
        result.checkAirports
          ? await refreshAirports(result.message)
          : result.message
      );
    } catch (error) {
      reportError(error, "mbia-request-form");
      setMessage("Could not reach the server. Please try again.");
    } finally {
      setSending(false);
      setTurnstileReset((n) => n + 1);
    }
  }

  if (received) {
    return <Received received={received} />;
  }
  const fields = [
    ...airportField(airports),
    ...definition.fields,
    ...SENDER_FIELDS,
  ];
  return (
    <form
      className="space-y-6"
      method="post"
      noValidate
      onSubmit={handleSubmit}
    >
      {definition.notice ? (
        <p className="bg-gaa-mist text-gaa-ink rounded-xl p-4">
          {definition.notice}
        </p>
      ) : null}
      {/* A change made while sending would be lost with the form. */}
      <fieldset className="min-w-0 space-y-6" disabled={sending}>
        {fields.map((field) => (
          <RequestFieldInput
            field={field}
            key={field.name}
            problem={problems[field.name]}
          />
        ))}
      </fieldset>
      <p className="text-gaa-muted text-sm">
        We use your answers only to handle this request. We remove them and your
        contact details {retentionDays} days after the request is closed. More
        in our{" "}
        <Link className="py-3.5 underline underline-offset-4" href="/privacy">
          privacy notice
        </Link>
        .
      </p>
      <Turnstile
        onToken={setTurnstileToken}
        resetKey={turnstileReset}
        siteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
      />
      {message ? (
        <p className="text-gaa-status-cancelled font-medium" role="alert">
          {message}
        </p>
      ) : null}
      <Button
        className="bg-gaa-navy hover:bg-gaa-navy-deep h-11 px-6 text-base text-white"
        disabled={sending}
        type="submit"
      >
        {sending ? "Sending…" : "Send request"}
      </Button>
    </form>
  );
}

export function RequestForm({ slug }: { slug: string }) {
  const [state, retry] = useRequestForms();
  const definition = requestFormBySlug(slug);
  if (state.status === "loading") {
    return <RequestsLoading kind={definition?.kind} />;
  }
  if (state.status === "failed") {
    return <RequestsFailed kind={definition?.kind} onRetry={retry} />;
  }
  if (!(definition && state.forms.kinds.includes(definition.kind))) {
    return (
      <p>
        This form is not available right now. Please{" "}
        <OtherWay kind={definition?.kind} />.
      </p>
    );
  }
  return (
    <OpenForm
      airports={state.forms.airports}
      definition={definition}
      retentionDays={state.forms.retention_days}
    />
  );
}
