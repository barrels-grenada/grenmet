"use client";

import { CircleCheck, OctagonX } from "lucide-react";
import { useRef, useState } from "react";
import { FIELD, LINK } from "@/components/controls";
import { WriterField } from "@/components/writer";
import type { Answer } from "@/lib/passes/question";

interface Reply {
  answer?: Answer;
  message?: string;
}

const NO_ANSWER = "No answer came back. Check your connection and try again.";
const TIMEOUT_MS = 20_000;

/**
 * One field and its answer below it. The answer goes away as soon as the field
 * changes, so it never stands beside another number.
 */
export function Ask({
  action,
  base,
  button,
  hint,
  label,
  name,
}: Readonly<{
  action: string;
  /** Where a found pass opens; its id is added. */
  base: string;
  button: string;
  hint: string;
  label: string;
  name: string;
}>) {
  const [reply, setReply] = useState<Reply | null>(null);
  const [busy, setBusy] = useState(false);
  /** Counts questions: a late answer to an earlier one is dropped. */
  const asked = useRef(0);

  function forget() {
    asked.current += 1;
    setBusy(false);
    setReply(null);
  }

  async function send(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    forget();
    const mine = asked.current;
    setBusy(true);
    let next: Reply;
    try {
      const response = await fetch(action, {
        body: JSON.stringify(Object.fromEntries(data)),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      next =
        response.status === 401
          ? { message: "Your session ended. Sign in again." }
          : ((await response.json()) as Reply);
    } catch {
      next = { message: NO_ANSWER };
    }
    if (mine !== asked.current) return;
    setBusy(false);
    setReply(next);
  }

  const answer = reply?.answer;
  const Icon = answer?.good ? CircleCheck : OctagonX;
  return (
    <form
      action={action}
      aria-busy={busy}
      autoComplete="off"
      className="max-w-xl space-y-3"
      method="post"
      onSubmit={send}
    >
      <WriterField />
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-0 grow">
          {label}
          <input
            autoComplete="off"
            className={FIELD}
            maxLength={160}
            name={name}
            onChange={forget}
            required
          />
        </label>
        <button className={LINK} type="submit">
          {button}
        </button>
      </div>
      <p className="text-muted-foreground">{hint}</p>
      <noscript>The answer shows only when scripts are on.</noscript>
      <div role="status">
        {busy ? <p>Asking…</p> : null}
        {reply ? (
          <div
            className={`rounded-md border px-4 py-3 ${answer && answer.good !== false ? "border-primary" : "border-destructive"}`}
          >
            <p className="flex items-start gap-2 font-semibold">
              {answer?.good === undefined ? null : (
                <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              )}
              {answer?.text ?? reply.message ?? NO_ANSWER}
            </p>
            {answer?.links?.length ? (
              <ul className="mt-2 divide-y">
                {answer.links.map(({ id, words }) => (
                  <li key={id}>
                    <a
                      className="inline-flex min-h-12 max-w-full min-w-0 items-center underline underline-offset-2"
                      href={`${base}/${encodeURIComponent(id)}`}
                    >
                      {words}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </form>
  );
}
