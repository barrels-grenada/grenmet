"use client";

import type { RefObject } from "react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useWriter } from "@/components/writer";
import { FIRST_SAVED, openWords } from "@/lib/kept-words";

export function useKeptWords(
  form: RefObject<HTMLFormElement | null>,
  action: string,
  enabled: boolean,
  onReturn: (form: HTMLFormElement, request?: string | null) => void,
  onSavedAfterLeaving?: (
    form: HTMLFormElement,
    clear: boolean,
    id?: string
  ) => void
) {
  const writer = useWriter();
  const draft = useRef<ReturnType<typeof openWords>>(undefined);
  const opened = useRef("");
  const notice = useRef<HTMLDivElement>(null);
  const [returned, setReturned] =
    useState<NonNullable<ReturnType<typeof openWords>>["returned"]>();
  const [sendState, setSendState] = useState<"sending" | "unanswered">();
  const [late, setLate] = useState("");
  const restore = useEffectEvent(onReturn);
  const savedAfterLeaving = useEffectEvent(
    (own: HTMLFormElement, clear: boolean, id?: string) =>
      onSavedAfterLeaving?.(own, clear, id)
  );
  useEffect(() => {
    const own = form.current;
    if (!(enabled && writer && own)) {
      draft.current = undefined;
      opened.current = "";
      return;
    }
    const scope = JSON.stringify([action, writer]);
    if (opened.current !== scope) {
      opened.current = scope;
      draft.current = openWords(own, writer);
      const kept = draft.current;
      setReturned(kept?.returned);
      setSendState(kept?.sendState);
      setLate(kept?.late ?? "");
      if (kept?.returned || kept?.late) {
        for (
          let fold = own.closest("details");
          fold;
          fold = fold.parentElement?.closest("details") ?? null
        ) {
          fold.open = true;
        }
        if (kept.returned) restore(own, kept.request);
      }
    }
    return draft.current?.listen((clear, saved, answer, request) => {
      setSendState(draft.current?.sendState);
      if (!answer) return;
      if (clear || request) savedAfterLeaving(own, clear, request);
      setLate(
        answer.kind === "saved"
          ? FIRST_SAVED
          : (answer.message ?? "The form was refused.")
      );
      setReturned((notice) =>
        clear || !notice
          ? undefined
          : {
              ...notice,
              conflicts: notice.conflicts.filter(
                ({ name }) => !saved.has(name)
              ),
              unavailable: notice.unavailable.filter(
                ({ name }) => !saved.has(name)
              ),
            }
      );
    });
  }, [action, enabled, form, writer]);

  return {
    returned,
    sendState,
    late,
    notice,
    hasRequest: Boolean(draft.current?.request),
    needsChoice: Boolean(returned?.conflicts.length),
    allowsSubmit() {
      if (!draft.current?.needsChoice) return true;
      notice.current?.focus();
      return false;
    },
    begin(keepField?: string) {
      const settle = draft.current?.begin(keepField);
      setSendState(draft.current?.sendState);
      setLate("");
      return settle ?? (() => undefined);
    },
    choose(useCurrent: boolean) {
      draft.current?.choose(useCurrent);
      setReturned(
        (notice) => notice && { ...notice, conflicts: [], recordChanged: false }
      );
      notice.current?.focus();
    },
    keep: () => draft.current?.keep(),
    drop() {
      draft.current?.drop();
      setReturned(undefined);
    },
    /** For a form that gets a new request number. */
    ownOpening: () => draft.current?.ownOpening(),
    saved() {
      draft.current?.drop();
      draft.current = undefined;
      setReturned(undefined);
    },
    savedInPlace(same: boolean, request?: string) {
      if (same) draft.current?.restart();
      else {
        draft.current?.drop();
        draft.current?.keep(request);
      }
      setReturned(undefined);
    },
  };
}

const NOTICE_BUTTON =
  "inline-flex min-h-11 items-center underline underline-offset-2";

export function KeptWordsNotice({
  draft,
  onClear,
  onChoose,
}: {
  draft: ReturnType<typeof useKeptWords>;
  onClear?: () => void;
  onChoose?: () => void;
}) {
  const late = draft.late ? <p role="status">{draft.late}</p> : null;
  if (!draft.returned) return late;
  const { conflicts, recordChanged, unavailable } = draft.returned;
  const unanswered = draft.sendState === "unanswered";
  return (
    <div
      className="scroll-my-24 space-y-2 text-sm"
      ref={draft.notice}
      tabIndex={-1}
    >
      {late}
      <p role="status">
        What you filled in was kept.{" "}
        {draft.sendState === "sending"
          ? "It is still being sent."
          : sendWords(unanswered, draft.hasRequest)}
        {recordChanged && !conflicts.length
          ? " The record has changed since you started editing."
          : ""}
      </p>
      {unavailable.length ? (
        <>
          <p>The form no longer offers these fields or choices. You had:</p>
          <FieldWords fields={unavailable} />
        </>
      ) : null}
      {conflicts.length ? (
        <>
          <p>
            These fields have changed. Choose which text to use before sending.
          </p>
          <FieldWords fields={conflicts} />
          <div className="flex flex-wrap gap-x-4">
            <button
              className={NOTICE_BUTTON}
              onClick={() => {
                draft.choose(true);
                onChoose?.();
              }}
              type="button"
            >
              Use the current text
            </button>
            <button
              className={NOTICE_BUTTON}
              onClick={() => {
                draft.choose(false);
                onChoose?.();
              }}
              type="button"
            >
              Keep my text
            </button>
          </div>
        </>
      ) : null}
      {onClear ? (
        <button className={NOTICE_BUTTON} onClick={onClear} type="button">
          Clear the form
        </button>
      ) : null}
    </div>
  );
}

function sendWords(unanswered: boolean, hasRequest: boolean) {
  if (!unanswered) return "It is not sent yet.";
  return hasRequest
    ? "No answer came back. Sending the same text again makes no second record."
    : "It was sent, but no answer came back. Look for it before sending again.";
}

function FieldWords({
  fields,
}: {
  fields: { name: string; label: string; text: string; offered?: string }[];
}) {
  return (
    <dl className="space-y-2">
      {fields.map(({ name, label, text, offered }) => (
        <div key={name}>
          <dt className="font-semibold">{label}</dt>
          <dd className="wrap-anywhere whitespace-pre-wrap">{text}</dd>
          {offered ? (
            <dd className="wrap-anywhere">Offered now {offered}</dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
