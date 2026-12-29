"use client";

import type {
  SenderRequestCreate,
  SenderRequestReceived,
} from "@barrelsgd/api-client";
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
import type { RequestResult } from "@/lib/requests-api";
import { loadRequestForms, sendRequest } from "@/lib/requests-api";
import { useRequestForms } from "@/lib/use-request-forms";

const UNCONFIRMED =
  "We could not confirm whether your request was received. Your answers are still here. Send it again to check.";

function Received({ received }: { received: SenderRequestReceived }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is gone: move the reader to what replaced it.
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="space-y-4">
      <h2
        className="text-sign font-extrabold outline-none"
        ref={heading}
        tabIndex={-1}
      >
        We received your request
      </h2>
      <p>Your reference is</p>
      <p className="bg-gaa-yellow text-gaa-ink w-fit rounded-[10px] px-4 py-3 text-xl font-semibold tracking-wide tabular-nums">
        {received.reference}
      </p>
      <p className="text-gaa-muted">
        Please keep it. With this reference and your email address you can{" "}
        <Link
          className="text-gaa-ink font-medium underline underline-offset-4"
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
  const [pending, setPending] = useState<SenderRequestCreate | null>(null);
  const sendingNow = useRef(false);
  const key = useRef<string>(undefined);
  const lastAnswers = useRef<string>(undefined);
  const airportCorrected = useRef(false);

  function readSubmission(form: HTMLFormElement): SenderRequestCreate | null {
    const data = new FormData(form);
    // Answers that were sent before may be stored, so a day that has passed since
    // then must not stop them.
    const again = parseRequest(definition, airports, data, null);
    const parsed =
      again.ok && lastAnswers.current === JSON.stringify(again.body)
        ? again
        : parseRequest(definition, airports, data, new Date());
    if (!parsed.ok) {
      setProblems(parsed.problems);
      setMessage("Please correct the marked answers.");
      const [first] = Object.keys(parsed.problems);
      form.querySelector<HTMLElement>(`#request-${first}`)?.focus();
      return null;
    }
    lastAnswers.current = JSON.stringify(parsed.body);
    key.current ??= crypto.randomUUID();
    // A delayed original can still reach the lock before a corrected send.
    return {
      ...parsed.body,
      request_key: key.current,
      ...(airportCorrected.current ? { airport_corrected: true } : {}),
      retention_days: retentionDays,
    };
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

  async function showRefusal(
    result: Extract<RequestResult<SenderRequestReceived>, { ok: false }>,
    body: SenderRequestCreate
  ) {
    if (result.checkAirports) {
      // The list can change back before the refresh reaches it.
      airportCorrected.current = true;
      setPending(null);
      setMessage(await refreshAirports(result.message));
    } else if (result.invalidBody || result.dateField) {
      lastAnswers.current = undefined;
      setPending(null);
      const field = definition.fields.find(
        ({ name }) => name === result.dateField
      );
      if (field) setProblems({ [field.name]: field.problem });
      setMessage(field ? "Please correct the marked answers." : result.message);
    } else if (pending || result.unconfirmed) {
      setPending(body);
      setMessage(`${result.message} ${UNCONFIRMED}`);
    } else {
      setMessage(result.message);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendingNow.current) {
      return;
    }
    const body = pending ?? readSubmission(event.currentTarget);
    if (!body) return;
    setProblems({});
    setMessage(null);
    sendingNow.current = true;
    setSending(true);
    try {
      const result = await sendRequest(env.NEXT_PUBLIC_API_URL, {
        ...body,
        turnstile_token: turnstileToken ?? undefined,
      });
      if (result.ok) {
        setReceived(result.data);
        return;
      }
      await showRefusal(result, body);
    } catch (error) {
      reportError(error, "mbia-request-form");
      setPending(body);
      setMessage(UNCONFIRMED);
    } finally {
      sendingNow.current = false;
      setSending(false);
      setTurnstileToken(null);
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
        <p className="bg-gaa-mist text-gaa-ink rounded-[10px] p-4">
          {definition.notice}
        </p>
      ) : null}
      {/* A change made while sending would be lost with the form. */}
      <fieldset
        className="min-w-0 space-y-6"
        disabled={sending || pending !== null}
      >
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
        className="bg-gaa-green hover:bg-gaa-deep min-h-13 px-6 pt-0.5 text-[17px] font-extrabold text-white"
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
      key={definition.kind}
      retentionDays={state.forms.retention_days}
    />
  );
}
