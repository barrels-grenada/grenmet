"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import type { CaseRiskGridPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { FormEvent, ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { KeptWordsNotice, useKeptWords } from "@/components/use-kept-words";
import { WriterField } from "@/components/writer";

import { readFormAnswer, typingElsewhere } from "@/lib/kept-words";
import { goTo, readAgain } from "@/lib/next-page";
import { SEND_AGAIN } from "@/lib/once";

type Now = { label: string; text: string }[];

/** What the answer to a refused save brings to help the person decide. */
interface Answer {
  again?: { grid?: CaseRiskGridPublic; now?: Now; seen?: string };
  kind?: string;
  message?: string;
  to?: string;
}

type State =
  | { kind: "busy" }
  | { kind: "idle" }
  | {
      kind: "kept";
      next?: "look" | "reload" | "sign-in";
      now?: Now;
      text: string;
    }
  | { kind: "saved" };

const FormState = createContext<State["kind"]>("idle");

/** The risk grid as it is now, when a save was refused because it changed. */
const NewGrid = createContext<CaseRiskGridPublic | undefined>(undefined);
export const useNewGrid = () => useContext(NewGrid);

/** Forms on this page with text that is not saved yet. */
const unsaved = new Set<HTMLFormElement>();

const UNSURE =
  "We could not confirm whether this was saved. Your text is still here. Open the issue in a new tab and check before you send it again.";

const OTHERS_FIRST =
  "Nothing was sent yet. Another part of this page has text that is not saved, and it could not be saved after this step. Save that text first, or reload the page to drop it.";

/** Nothing more goes in while it saves, once it has, or from an old page. */
const closed = (state: State) =>
  state.kind === "busy" ||
  state.kind === "saved" ||
  (state.kind === "kept" && state.next === "reload");

/** The fields are locked while the form saves, so the focus moves to what is said. */
function focusSaid(
  state: State,
  form: HTMLFormElement | null,
  problem: HTMLDivElement | null,
  progress: HTMLParagraphElement | null
) {
  if (state.kind === "idle") return;
  if (state.kind !== "kept") {
    progress?.focus();
    return;
  }
  // A late answer must not pull the person out of another form.
  if (!(state.next === "reload" && typingElsewhere(form))) problem?.focus();
}

/** What the person can do about a form that was not saved. */
function NextStep({ next }: { next?: "look" | "reload" | "sign-in" }) {
  return (
    <>
      {next === "sign-in" ? (
        <p className="mt-1">
          <a
            className="font-medium underline underline-offset-4"
            href="/signin"
            rel="noopener"
            target="_blank"
          >
            Sign in in a new tab
          </a>
          , then send this again.
        </p>
      ) : null}
      {next === "reload" ? (
        <button
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          onClick={readAgain}
          type="button"
        >
          Read the page again
        </button>
      ) : null}
      {next === "look" ? (
        <p className="mt-1">
          <a
            className="font-medium underline underline-offset-4"
            href={window.location.pathname}
            rel="noopener"
            target="_blank"
          >
            See the issue as it is now, in a new tab
          </a>
        </p>
      ) : null}
    </>
  );
}

/**
 * A real HTML form: with scripts off it posts to its route, which answers by
 * itself. With scripts it posts in place, so a refusal shows here and every
 * word stays in its field.
 */
export function SafetyForm({
  action,
  afterOthers = false,
  children,
  className = "space-y-4",
  comesBack = true,
  label,
  once,
  seen,
}: {
  action: string;
  /** For a step that locks the page's other forms: they must be saved first. */
  afterOthers?: boolean;
  children: ReactNode;
  className?: string;
  comesBack?: boolean;
  label?: string;
  /** For a form that makes a record: its own id, so a second send makes no second one. */
  once?: string;
  /** The print of what this person saw (`seenPrint`). */
  seen?: string;
}) {
  const form = useRef<HTMLFormElement>(null);
  const sent = useRef(false);
  const problem = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLParagraphElement>(null);
  const problemId = useId();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [grid, setGrid] = useState<CaseRiskGridPublic>();
  // After a refusal that showed what the issue says now, that is what was seen.
  const [shown, setShown] = useState(seen);
  const [request, setRequest] = useState(once);
  const draft = useKeptWords(
    form,
    action,
    comesBack,
    (own, id) => {
      if (id) setRequest(id);
      unsaved.add(own);
    },
    (own, clear, id) => {
      if (clear) unsaved.delete(own);
      // It may show a record, which the late save has made old.
      if (clear && !once) {
        setState({
          kind: "kept",
          next: "reload",
          text: "Read the page again before you change this.",
        });
      }
      if (id) setRequest(id);
    }
  );
  // With `seen` a second send is compared with the issue first, so look instead.
  const unsure = once && !seen ? SEND_AGAIN : UNSURE;

  useEffect(() => {
    const own = form.current;
    const warn = (event: BeforeUnloadEvent) => {
      if (own && unsaved.has(own)) event.preventDefault();
    };
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (sent.current) readAgain();
      else setState({ kind: "idle" });
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pageshow", restored);
      if (own) unsaved.delete(own);
    };
  }, []);

  useEffect(
    () => focusSaid(state, form.current, problem.current, progress.current),
    [state]
  );

  function refused({ again, kind, message }: Answer, status: number) {
    if (status === 401) {
      const checking = checkSignIn();
      setState({
        kind: "kept",
        next: checking ? undefined : "sign-in",
        text: checking
          ? "Not saved yet. Your text is still here. Send it again."
          : "Your session ended, so this was not saved. Your text is still here.",
      });
      return;
    }
    if (again?.grid) setGrid(again.grid);
    if (again?.seen) setShown(again.seen);
    setState({
      kind: "kept",
      next: seen && status === 409 ? "look" : undefined,
      now: again?.now,
      text: message && kind !== "unsure" ? message : unsure,
    });
  }

  function saved(own: HTMLFormElement, to: string) {
    sent.current = true;
    draft.saved();
    unsaved.delete(own);
    if (!own.isConnected) return;
    if (once) setRequest(crypto.randomUUID());
    own.reset();
    if (unsaved.size > 0) setState({ kind: "saved" });
    else goTo(to);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.allowsSubmit()) return;
    if (closed(state)) return;
    const own = event.currentTarget;
    if (afterOthers && [...unsaved].some((other) => other !== own)) {
      setState({ kind: "kept", text: OTHERS_FIRST });
      return;
    }
    const { submitter } = event.nativeEvent as SubmitEvent;
    const body = Object.fromEntries(new FormData(own, submitter));
    setState({ kind: "busy" });
    const settle = draft.begin();
    try {
      const response = await fetch(action, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const answer = await readFormAnswer<Answer>(response, settle);
      if (!own.isConnected) return;
      if (response.status === 201 && answer.to) saved(own, answer.to);
      else refused(answer, response.status);
    } catch {
      settle();
      setState({ kind: "kept", text: unsure });
    }
  }

  return (
    <form
      action={action}
      aria-busy={state.kind === "busy"}
      aria-describedby={state.kind === "kept" ? problemId : undefined}
      aria-label={label}
      autoComplete="off"
      data-draft-holds={once ? undefined : ""}
      data-keeps-words={comesBack ? "" : undefined}
      method="post"
      noValidate={draft.needsChoice}
      onInput={() => {
        if (form.current) unsaved.add(form.current);
        draft.keep();
      }}
      onSubmit={submit}
      ref={form}
    >
      <WriterField />
      {request ? <input name="request" type="hidden" value={request} /> : null}
      {shown ? <input name="seen" type="hidden" value={shown} /> : null}
      <KeptWordsNotice draft={draft} />
      <div
        className={className}
        inert={state.kind === "busy" || state.kind === "saved"}
      >
        <FormState value={state.kind}>
          <NewGrid value={grid}>{children}</NewGrid>
        </FormState>
      </div>
      {state.kind === "kept" ? (
        <div
          className="border-destructive bg-destructive/10 mt-4 rounded-md border px-4 py-3 text-sm outline-none"
          id={problemId}
          ref={problem}
          role="alert"
          tabIndex={-1}
        >
          <p className="max-w-prose">{state.text}</p>
          {state.now?.length ? (
            <dl className="mt-2 max-w-prose space-y-2">
              {state.now.map(({ label, text }) => (
                <div key={label}>
                  <dt className="font-semibold">{label}</dt>
                  <dd className="wrap-anywhere whitespace-pre-wrap">{text}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <NextStep next={state.next} />
        </div>
      ) : null}
      <div role="status">
        {state.kind === "busy" || state.kind === "saved" ? (
          <p
            className="border-primary mt-4 rounded-md border px-4 py-3 text-sm outline-none"
            ref={progress}
            tabIndex={-1}
          >
            {state.kind === "busy"
              ? "Saving…"
              : "Saved. Another form on this page has text that is not saved yet, so the page was not refreshed. Save that text too."}
          </p>
        ) : null}
      </div>
    </form>
  );
}

export function SafetySubmit({
  children,
  name,
  outline,
  value,
}: {
  children: ReactNode;
  name?: string;
  outline?: boolean;
  value?: string;
}) {
  const state = useContext(FormState);
  return (
    <Button
      className="h-auto min-h-11 whitespace-normal"
      disabled={state === "busy" || state === "saved"}
      name={name}
      type="submit"
      value={value}
      variant={outline ? "outline" : "default"}
    >
      {children}
    </Button>
  );
}
