"use client";

import { useEffect, useRef, useState } from "react";
import { WriterField } from "@/components/writer";
import { goTo, nextPage } from "@/lib/next-page";
import { EXPIRED_NOTE_FORM, retryWindowEnded, SEND_AGAIN } from "@/lib/once";

/** Forms on this page with text that is not saved yet. */
const unsaved = new Set<HTMLFormElement>();

interface Said {
  /** What helps now: this page in a new tab, or read again in this one. */
  next?: "look" | "reload";
  text: string;
}

interface Answer {
  kind?: string;
  message?: string;
  to?: string;
}

const TYPED_SINCE: Said = {
  next: "reload",
  text: "Saved as it was when you pressed the button. What you typed after that is not saved: copy it, then read the page again.",
};
const OTHER_FORM: Said = {
  text: "Saved. Another form on this page has text that is not saved yet, so the page was not refreshed. Save that text too.",
};
const NO_ANSWER: Said = {
  next: "look",
  text: "No answer came back, so we do not know whether this was saved. Your text is still here. Check your connection, then look at the page in a new tab before you send it again.",
};
const RETRY_EXPIRED: Said = { next: "look", text: EXPIRED_NOTE_FORM };

/** After these the page has changed or may have; reading it here would drop the text. */
const LOOK_FIRST: ReadonlySet<string | undefined> = new Set([
  "conflict",
  "unsure",
]);

function unconfirmed(once: string | undefined): Said {
  return once ? { text: SEND_AGAIN } : NO_ANSWER;
}

function refused(
  status: number,
  answer: Answer | null,
  once: string | undefined
): Said {
  if (status === 401) {
    return { text: "Your session ended. Copy your text, then sign in again." };
  }
  if (!answer?.kind || (once && answer.kind === "unsure")) {
    return unconfirmed(once);
  }
  const text = answer.message ?? "That did not go through. Try again.";
  if (text === EXPIRED_NOTE_FORM) return RETRY_EXPIRED;
  if (answer.kind === "partial") return { next: "reload", text };
  return LOOK_FIRST.has(answer.kind) ? { next: "look", text } : { text };
}

/** Holds one typed field over a reload: the API stores the rest, not this one. */
const keptKey = (action: string) => `kept:${action}`;

function holdField(form: HTMLFormElement, action: string, name: string) {
  const data = new FormData(form);
  const kept = { text: data.get(name), writer: data.get("writer") };
  try {
    sessionStorage.setItem(keptKey(action), JSON.stringify(kept));
  } catch {
    // Storage can be off or full: the page still has to be read again.
  }
}

function putBack(form: HTMLFormElement, action: string, name: string) {
  const field = form.elements.namedItem(name);
  try {
    const kept = JSON.parse(sessionStorage.getItem(keptKey(action)) ?? "null");
    sessionStorage.removeItem(keptKey(action));
    // On a shared computer it may be another person's.
    const same = kept?.writer === new FormData(form).get("writer");
    if (field instanceof HTMLInputElement && same && kept.text) {
      field.value = kept.text;
    }
  } catch {
    // Nothing to put back.
  }
}

function Way({
  next,
  onReload,
}: Readonly<{ next: Said["next"]; onReload: () => void }>) {
  if (next === "reload") {
    return (
      <button
        className="min-h-11 underline underline-offset-2"
        onClick={() => {
          onReload();
          window.location.reload();
        }}
        type="button"
      >
        Read the page again
      </button>
    );
  }
  return next === "look" ? (
    <a
      className="inline-flex min-h-11 items-center underline underline-offset-2"
      href={`${window.location.pathname}${window.location.search}`}
      rel="noopener"
      target="_blank"
    >
      See the page as it is now, in a new tab
    </a>
  ) : null;
}

/**
 * A plain form that keeps what was typed when the server refuses it. Without
 * scripts it posts like any form; with them it sends the same fields, shows the
 * reason beside the buttons, leaves the text where it is and warns before the
 * page is left with text that is not saved.
 */
export function KeptForm({
  action,
  children,
  className,
  keep,
  once,
  onceOpenedAt,
}: Readonly<{
  action: string;
  children: React.ReactNode;
  className?: string;
  /** An input that a part save does not store, so a reload must bring it back. */
  keep?: string;
  /** For a form that makes a record: its own id, so a second send makes no second one. */
  once?: string;
  /** A note's retry window starts when the server rendered its key. */
  onceOpenedAt?: string;
}>) {
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  /** Saved, while another form keeps the page open: it must not go in twice. */
  const [done, setDone] = useState(false);
  // State arrives one render late; the ref stops a second press at once.
  const sending = useRef(false);
  const own = useRef<HTMLFormElement>(null);
  const words = useRef<HTMLParagraphElement>(null);
  const [request] = useState(once);
  const [openedAt] = useState(onceOpenedAt);
  const expired = () => openedAt !== undefined && retryWindowEnded(openedAt);

  useEffect(() => {
    const form = own.current;
    const warn = (event: BeforeUnloadEvent) => {
      if (form && unsaved.has(form)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (form) unsaved.delete(form);
    };
  }, []);

  function wentIn(form: HTMLFormElement, to: string | undefined) {
    unsaved.delete(form);
    if (unsaved.size === 0) {
      goTo(nextPage(to, window.location.href));
      return;
    }
    setDone(true);
    setBusy(false);
    setSaid(OTHER_FORM);
  }

  useEffect(() => {
    if (keep && own.current) putBack(own.current, action, keep);
  }, [action, keep]);

  // The answer stands under the button, which can be at the edge of the screen: the
  // focus brings it into view, as in the safety forms.
  useEffect(() => {
    if (said) words.current?.focus();
  }, [said]);

  async function send(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    if (expired()) {
      setSaid(RETRY_EXPIRED);
      return;
    }
    sending.current = true;
    setBusy(true);
    setSaid(null);
    const form = event.currentTarget;
    const { submitter } = event.nativeEvent;
    const typed = () => JSON.stringify([...new FormData(form, submitter)]);
    const data = new FormData(form, submitter);
    const sent = typed();
    try {
      const response = await fetch(action, {
        body: JSON.stringify(Object.fromEntries(data)),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const answer = (await response.json().catch(() => null)) as Answer | null;
      const same = typed() === sent;
      if (answer?.kind === "ok" && same) {
        wentIn(form, answer.to);
        return;
      }
      // Only a part went through, but the text did.
      if (answer?.kind === "partial" && same) unsaved.delete(form);
      if (answer?.kind === "ok") setSaid(TYPED_SINCE);
      else
        setSaid(
          expired() ? RETRY_EXPIRED : refused(response.status, answer, request)
        );
    } catch {
      setSaid(expired() ? RETRY_EXPIRED : unconfirmed(request));
    }
    sending.current = false;
    setBusy(false);
  }

  return (
    <form
      action={action}
      aria-busy={busy}
      className={className}
      method="post"
      onInput={(event) => unsaved.add(event.currentTarget)}
      onSubmit={send}
      ref={own}
    >
      <WriterField />
      {request ? <input name="request" type="hidden" value={request} /> : null}
      {openedAt ? (
        <input name="opened_at" type="hidden" value={openedAt} />
      ) : null}
      <div className="space-y-4" inert={done}>
        {children}
      </div>
      {said ? (
        <p
          className={`mt-4 scroll-my-24 rounded-md border px-4 py-3 outline-none ${done ? "border-primary" : "border-destructive"}`}
          ref={words}
          role={done ? "status" : "alert"}
          tabIndex={-1}
        >
          {said.text}{" "}
          <Way
            next={said.next}
            onReload={() => {
              if (keep && own.current) holdField(own.current, action, keep);
            }}
          />
        </p>
      ) : null}
    </form>
  );
}
