"use client";

import type { SenderRequestReceived } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { sendRequest } from "@/lib/requests-api";
import { useRequestForms } from "@/lib/use-request-forms";

interface Draft {
  answers: Map<string, string[]>;
  attempts: Map<string, string>;
}

const drafts = new Map<string, Draft>();

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function dropDraft(slug: string) {
  drafts.delete(slug);
  if (drafts.size === 0) {
    window.removeEventListener("beforeunload", warnBeforeLeaving);
  }
}

function restoreAnswers(
  fieldset: HTMLFieldSetElement,
  answers: Draft["answers"]
) {
  for (const input of fieldset.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >("input, select, textarea")) {
    const values = answers.get(input.name) ?? [];
    if (
      input instanceof HTMLInputElement &&
      (input.type === "checkbox" || input.type === "radio")
    ) {
      input.checked = values.includes(input.value);
    } else {
      input.value = values[0] ?? "";
    }
  }
}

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
  airports,
  definition,
  retentionDays,
}: {
  airports: readonly string[];
  definition: FormDefinition;
  retentionDays: number;
}) {
  const { slug } = definition;
  const [problems, setProblems] = useState<Problems>({});
  const [message, setMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [received, setReceived] = useState<SenderRequestReceived | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [restored, setRestored] = useState(() => drafts.has(slug));
  const attempts = useRef(
    drafts.get(slug)?.attempts ?? new Map<string, string>()
  );
  const questions = useRef<HTMLFieldSetElement>(null);
  const fields = [
    ...airportField(airports),
    ...definition.fields,
    ...SENDER_FIELDS,
  ];

  useLayoutEffect(() => {
    const draft = drafts.get(slug);
    if (draft && questions.current) {
      restoreAnswers(questions.current, draft.answers);
    }
  }, [slug]);

  function remember(data: FormData) {
    const answers = new Map<string, string[]>();
    for (const { name } of fields) {
      const values = data
        .getAll(name)
        .filter(
          (value): value is string => typeof value === "string" && value !== ""
        );
      if (values.length > 0) {
        answers.set(name, values);
      }
    }
    if (answers.size === 0) {
      dropDraft(slug);
      return;
    }
    const draft = { answers, attempts: attempts.current };
    if (drafts.size === 0) {
      window.addEventListener("beforeunload", warnBeforeLeaving);
    }
    drafts.set(slug, draft);
    return draft;
  }

  function clearForm() {
    const fieldset = questions.current;
    if (fieldset) {
      restoreAnswers(fieldset, new Map());
    }
    dropDraft(slug);
    attempts.current.clear();
    setRestored(false);
    setProblems({});
    setMessage(null);
    setTurnstileToken(null);
    setTurnstileReset((n) => n + 1);
    fieldset?.querySelector<HTMLElement>("input, select, textarea")?.focus();
  }

  function read(data: FormData) {
    // Answers that were sent before may be stored, so a day that has passed since
    // then must not stop them.
    const again = parseRequest(definition, airports, data, null);
    return again.ok && attempts.current.has(JSON.stringify(again.body))
      ? again
      : parseRequest(definition, airports, data, new Date());
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) {
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const draft = remember(data);
    const parsed = read(data);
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
        if (drafts.get(slug) === draft) {
          dropDraft(slug);
          attempts.current.clear();
        }
        setReceived(result.data);
        return;
      }
      setMessage(result.message);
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
      {restored ? (
        <div className="bg-gaa-mist text-gaa-ink flex flex-wrap items-center gap-x-4 rounded-[10px] px-4 py-2">
          <p>Your answers were kept.</p>
          <Button
            className="text-gaa-green min-h-11 px-0 font-bold underline"
            disabled={sending}
            onClick={clearForm}
            type="button"
            variant="link"
          >
            Clear the form
          </Button>
        </div>
      ) : null}
      {/* A change made while sending would be lost with the form. */}
      <fieldset
        className="min-w-0 space-y-6"
        disabled={sending}
        onChange={(event) => {
          if (event.currentTarget.form) {
            remember(new FormData(event.currentTarget.form));
          }
        }}
        ref={questions}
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
        contact details {retentionDays} days after{" "}
        {definition.kind === "footage"
          ? "we receive your request"
          : "the request is closed"}
        . More in our{" "}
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
      key={definition.slug}
      retentionDays={
        definition.kind === "footage" ? 90 : state.forms.retention_days
      }
    />
  );
}
