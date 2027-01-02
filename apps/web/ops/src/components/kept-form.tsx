"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import { createContext, useEffect, useRef, useState } from "react";
import { KeptWordsNotice, useKeptWords } from "@/components/use-kept-words";
import { holdUnsaved, useUnsavedText } from "@/components/use-unsent-photo";
import { WriterField } from "@/components/writer";
import type { Again } from "@/lib/actions";
import type { SettleSend } from "@/lib/kept-words";
import {
  dropAllWords,
  PRIVATE_NOTE_REFUSED,
  readFormAnswer,
  typingElsewhere,
} from "@/lib/kept-words";
import { goTo, leaveFor, nextPage, readAgain } from "@/lib/next-page";
import { SEND_AGAIN } from "@/lib/once";
import { underWay, unsaved, unsentPhotos } from "@/lib/unsaved";

/** Longer than the server waits for FastAPI, twice. */
const STAY_TIMEOUT_MS = 30_000;

export const KeptFormBusy = createContext(false);

interface Said {
  good?: boolean;
  keepField?: boolean;
  /** What helps now: this page in a new tab, or read again in this one. */
  next?: "look" | "reload";
  text: string;
}

/** For a form that is one of many on its page: saving it leaves the page open. */
export interface Stay {
  /**
   * Called when somebody else was first, with what stands now and what was sent.
   * The page then shows both, so no link to a new tab is needed.
   */
  overtaken?: (again: Again, data: FormData, form: HTMLFormElement) => void;
  /** Puts in what is only known at the moment of sending. */
  prepare: (data: FormData) => void;
  /** Called once it is saved, with what was sent; returns the words to show. */
  saved: (data: FormData) => string;
}

interface Answer {
  again?: Again;
  code?: string;
  /** Saving it took the page away from this person. */
  gone?: boolean;
  kind?: string;
  message?: string;
  to?: string;
}

const TYPED_SINCE: Said = {
  next: "reload",
  text: "Saved as it was when you pressed the button. What you typed after that is not saved: copy it, then read the page again.",
};
const TYPED_SINCE_HERE: Said = {
  text: "Saved as it was when you pressed the button. What you changed after that is not saved yet: save again.",
};
const OTHER_FORM: Said = {
  text: "Saved. Another part of this page has text or a photo that is not saved yet, so the page was not refreshed. Save that too, or copy the text if this record is closed now.",
};
const OTHER_FORM_LAST: Said = {
  next: "reload",
  text: "Saved. Another part of this page has unsaved text or a photo. Copy the text before you read the page again.",
};
const OTHER_SENDING: Said = {
  text: "Saved. Another part of this page is still being saved. Wait for it to finish before refreshing.",
};
const STILL_SENDING: Said = {
  text: "Another part of this page is still being saved, so nothing was sent. Wait a moment, then press the button again.",
};
const PHOTO_WAITS: Said = {
  text: "A photo on this page did not go out yet, so nothing was sent. Wait for it, send it again or leave it out first.",
};
const LEAVING: Said = {
  text: "This is not saved yet. Save it first, or press the link again to leave without it.",
};
const NO_ANSWER: Said = {
  next: "look",
  text: "No answer came back, so we do not know whether this was saved. Your text is still here. Check your connection, then look at the page in a new tab before you send it again.",
};

function post(action: string, data: FormData, bounded: boolean) {
  return fetch(action, {
    body: JSON.stringify(Object.fromEntries(data)),
    headers: { "content-type": "application/json" },
    method: "POST",
    // The form is locked meanwhile, so the wait must end.
    ...(bounded ? { signal: AbortSignal.timeout(STAY_TIMEOUT_MS) } : {}),
  });
}

/** Sends it, and counts it as under way until the answer is read. */
async function ask(
  form: HTMLFormElement,
  action: string,
  data: FormData,
  bounded: boolean,
  last: boolean,
  settle: SettleSend
) {
  underWay.set(form, last);
  try {
    const response = await post(action, data, bounded);
    const answer = await readFormAnswer<Answer>(response, settle);
    return { answer, status: response.status };
  } finally {
    underWay.delete(form);
  }
}

/** Leaves a page that the person may not see any more. */
function leftFor(answer: Answer | null): boolean {
  if (!(answer?.kind === "ok" && answer.gone)) return false;
  // Whatever still stands here has nowhere to go, so nothing asks to stay.
  unsaved.clear();
  dropAllWords();
  leaveFor(nextPage(answer.to, window.location.href));
  return true;
}

/** After these the page has changed or may have; reading it here would drop the text. */
const LOOK_FIRST: ReadonlySet<string | undefined> = new Set([
  "conflict",
  "unsure",
]);

function refused(status: number, answer: Answer | null): Said {
  if (status === 401) {
    if (checkSignIn()) return { text: "Not saved yet. Send it again." };
    return { text: "Your session ended. Copy your text, then sign in again." };
  }
  const text = answer?.message ?? "That did not go through. Try again.";
  if (answer?.kind === "partial")
    return { keepField: true, next: "reload", text };
  return LOOK_FIRST.has(answer?.kind) ? { next: "look", text } : { text };
}

const READ_AGAIN: Said = {
  good: true,
  next: "reload",
  text: "Read the page again before you change this.",
};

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
  readTo,
}: Readonly<{ next: Said["next"]; onReload: () => void; readTo?: string }>) {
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
      href={readTo ?? `${window.location.pathname}${window.location.search}`}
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
  draftKey,
  comesBack = false,
  ends = false,
  adds = false,
  keep,
  once,
  last = false,
  stay,
  overtaken = stay?.overtaken,
  onStepUp,
  onUnknown,
  onDraftRestore,
  uncertain,
  uncertainRead,
  paused = false,
}: Readonly<{
  action: string;
  children: React.ReactNode;
  className?: string;
  draftKey?: string;
  /** What was typed is there again when the person comes back to the page. */
  comesBack?: boolean;
  /** It only adds to a list, so it can be emptied again (as with `once`). */
  adds?: boolean;
  /** Saving it leaves the other forms of the page without a purpose. */
  ends?: boolean;
  /** An input that a part save does not store, so a reload must bring it back. */
  keep?: string;
  /** For a form that makes a record: its own id, so a second send makes no second one. */
  once?: string;
  /** For a form that ends or pauses the record: what still waits would be lost. */
  last?: boolean;
  stay?: Stay;
  overtaken?: Stay["overtaken"];
  onStepUp?: (retry: () => void) => void;
  onUnknown?: () => void;
  onDraftRestore?: (form: HTMLFormElement) => void;
  uncertain?: string;
  uncertainRead?: string;
  paused?: boolean;
}>) {
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  /** Saved, while another form keeps the page open: it must not go in twice. */
  const [done, setDone] = useState(false);
  // State arrives one render late; the ref stops a second press at once.
  const sending = useRef(false);
  /** It went in and the page was left. */
  const sent = useRef(false);
  const used = useRef(false);
  const own = useRef<HTMLFormElement>(null);
  const words = useRef<HTMLParagraphElement>(null);
  const [request, setRequest] = useState(once);
  /** It may show values of a record, which a late save makes old. */
  const holds = !(adds || once);
  const draft = useKeptWords(
    own,
    action,
    comesBack,
    (form, id) => {
      if (id) setRequest(id);
      holdUnsaved(form);
      onDraftRestore?.(form);
    },
    (form, clear, id) => {
      if (clear) unsaved.delete(form);
      if (clear && holds) {
        used.current = true;
        setSaid(READ_AGAIN);
      }
      if (id) setRequest(id);
    }
  );

  useEffect(() => {
    const form = own.current;
    const warn = (event: BeforeUnloadEvent) => {
      if (form && unsaved.has(form)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (form) unsaved.delete(form);
      if (form) underWay.delete(form);
    };
  }, []);

  // The browser can bring back the whole page as it was left, with a form that was sent.
  useEffect(() => {
    const show = (event: PageTransitionEvent) => {
      if (event.persisted && sent.current) readAgain();
    };
    window.addEventListener("pageshow", show);
    return () => window.removeEventListener("pageshow", show);
  }, []);

  function savedHere(form: HTMLFormElement, data: FormData, same: boolean) {
    const text = stay?.saved(data) ?? "";
    if (same) unsaved.delete(form);
    setSaid(same ? { good: true, text } : TYPED_SINCE_HERE);
  }

  function wentIn(form: HTMLFormElement, to: string | undefined) {
    unsaved.delete(form);
    if (comesBack) {
      form.reset();
      sent.current = true;
    }
    if (unsaved.size === 0 && underWay.size === 0) {
      goTo(nextPage(to, window.location.href));
      return;
    }
    setDone(true);
    setBusy(false);
    if (unsaved.size === 0) setSaid(OTHER_SENDING);
    else setSaid(last || ends ? OTHER_FORM_LAST : OTHER_FORM);
  }

  // A new object each time, so that the focus comes back to the words.
  useUnsavedText(own, () => setSaid({ ...LEAVING }));

  useEffect(() => {
    if (keep && own.current) putBack(own.current, action, keep);
  }, [action, keep]);

  function startEmpty() {
    const form = own.current;
    if (!form) return;
    form.reset();
    unsaved.delete(form);
    draft.drop();
    draft.ownOpening();
    // The page's own id may be used already, and what comes now is a new record.
    if (once) setRequest(crypto.randomUUID());
    // The pressed button goes away: the focus goes on to the first field.
    form
      .querySelector<HTMLElement>(
        "input:enabled:not([type=hidden]), textarea, select"
      )
      ?.focus();
  }

  // The answer stands under the button, which can be at the edge of the screen: the
  // focus brings it into view, as in the safety forms.
  useEffect(() => {
    // Saved in place: the pressed button may be gone, but nothing should move.
    if (!said) return;
    // A late answer must not pull the person out of another form.
    if (said === READ_AGAIN && typingElsewhere(own.current)) return;
    words.current?.focus({ preventScroll: said.good });
  }, [said]);

  function notSaved(
    status: number,
    answer: Answer | null,
    data: FormData,
    form: HTMLFormElement
  ): Said {
    if (answer?.again && overtaken) {
      overtaken(answer.again, data, form);
      return { text: answer.message ?? "" };
    }
    if (uncertain && answer?.kind === "unsure")
      return { next: "look", text: uncertain };
    if (once && answer?.kind === "unsure") return { text: SEND_AGAIN };
    return refused(status, answer);
  }

  function finish(
    form: HTMLFormElement,
    data: FormData,
    answer: Answer | null,
    status: number,
    same: boolean
  ) {
    if (leftFor(answer)) return true;
    if (answer?.kind === "ok") {
      if (stay) savedHere(form, data, same);
      else if (same) {
        wentIn(form, answer.to);
        return true;
      } else {
        used.current = true;
        sent.current = comesBack;
        setSaid({ ...TYPED_SINCE, keepField: data.get("intent") === "save" });
      }
      return false;
    }
    if (answer?.kind === "partial" && !same) used.current = true;
    if (status === 403 && data.get("private") === "true") {
      form.reset();
      // The text goes; the choice stays for the note written again.
      const choice = form.querySelector<HTMLInputElement>(
        "[data-draft-privacy]"
      );
      if (choice) choice.checked = true;
      draft.keep();
      unsaved.delete(form);
      setSaid({ text: PRIVATE_NOTE_REFUSED });
      return false;
    }
    setSaid(notSaved(status, answer, data, form));
    return false;
  }

  function keepAfterSave(form: HTMLFormElement, answer: Answer, same: boolean) {
    if (!(stay && form.isConnected && answer.kind === "ok" && !answer.gone)) {
      draft.saved();
      return;
    }
    const next = comesBack && once ? crypto.randomUUID() : undefined;
    if (next) setRequest(next);
    draft.savedInPlace(same, next);
  }

  function challenge(answer: Answer, verified: boolean, retry: () => void) {
    if (answer.code !== "step_up_required" || verified || !onStepUp)
      return false;
    onStepUp(retry);
    return true;
  }

  function noAnswer() {
    onUnknown?.();
    if (uncertain) return { next: "look" as const, text: uncertain };
    return once ? { text: SEND_AGAIN } : NO_ANSWER;
  }

  async function send(
    form: HTMLFormElement,
    submitter: HTMLElement | null,
    verified = false
  ) {
    if (!form.isConnected || sending.current || used.current || done) return;
    sending.current = true;
    setBusy(true);
    setSaid(null);
    const typed = () => JSON.stringify([...new FormData(form, submitter)]);
    const data = new FormData(form, submitter);
    const before = typed();
    stay?.prepare(data);
    const settle = draft.begin(keep);
    try {
      const { answer, status } = await ask(
        form,
        action,
        data,
        stay !== undefined,
        last,
        settle
      );
      if (!form.isConnected) return;
      const same = typed() === before;
      if (answer.kind === "ok") keepAfterSave(form, answer, same);
      if (answer.kind === "unsure") onUnknown?.();
      const challenged =
        same &&
        challenge(answer, verified, () => {
          if (typed() === before) void send(form, submitter, true);
        });
      if (!challenged && finish(form, data, answer, status, same)) return;
    } catch {
      settle();
      setSaid(noAnswer());
    }
    sending.current = false;
    setBusy(false);
  }

  function start(event: React.SubmitEvent<HTMLFormElement>) {
    if (!draft.allowsSubmit()) {
      event.preventDefault();
      return;
    }
    const others = [...underWay].some(
      ([form, ends]) => form !== event.currentTarget && (last || ends)
    );
    const waits = others ? STILL_SENDING : PHOTO_WAITS;
    if (!(others || (last && unsentPhotos.size > 0))) {
      event.preventDefault();
      if (!paused) void send(event.currentTarget, event.nativeEvent.submitter);
      return;
    }
    event.preventDefault();
    // A new object each time, so that the focus comes back to the words.
    setSaid({ ...waits });
  }

  return (
    <form
      action={action}
      aria-busy={busy}
      autoComplete="off"
      className={className ?? "space-y-3"}
      data-draft-holds={holds ? "" : undefined}
      data-draft-key={draftKey}
      data-keeps-words={comesBack ? "" : undefined}
      method="post"
      noValidate={draft.needsChoice}
      onInput={(event) => {
        holdUnsaved(event.currentTarget);
        draft.keep();
      }}
      onReset={(event) => {
        draft.drop();
        // The form takes its own fields back; here only the warning goes.
        if (!stay) return;
        event.preventDefault();
        unsaved.delete(event.currentTarget);
      }}
      onSubmit={start}
      ref={own}
    >
      <WriterField />
      {request ? <input name="request" type="hidden" value={request} /> : null}
      {done ? null : (
        <KeptWordsNotice
          draft={draft}
          onChoose={() => own.current && onDraftRestore?.(own.current)}
          onClear={startEmpty}
        />
      )}
      <div
        className="space-y-4"
        inert={done || paused || (busy && stay !== undefined)}
      >
        <KeptFormBusy value={busy}>{children}</KeptFormBusy>
      </div>
      {said ? (
        <p
          className={`scroll-my-24 rounded-md border px-4 py-3 outline-none ${done || said.good ? "border-primary" : "border-destructive"}`}
          ref={words}
          role={done || said.good ? "status" : "alert"}
          tabIndex={-1}
        >
          {said.text}{" "}
          <Way
            next={said.next}
            onReload={() => {
              if (keep && own.current && (!used.current || said.keepField))
                holdField(own.current, action, keep);
            }}
            readTo={uncertainRead}
          />
        </p>
      ) : null}
    </form>
  );
}
