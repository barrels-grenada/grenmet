"use client";

import type { RefObject } from "react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useWriter } from "@/components/writer";
import { openWords } from "@/lib/kept-words";

export function useKeptWords(
  form: RefObject<HTMLFormElement | null>,
  action: string,
  enabled: boolean,
  onReturn: (form: HTMLFormElement, request?: string | null) => void,
  onSavedAfterLeaving?: (form: HTMLFormElement) => void
) {
  const writer = useWriter();
  const draft = useRef<ReturnType<typeof openWords>>(undefined);
  const opened = useRef("");
  const notice = useRef<HTMLDivElement>(null);
  const [returned, setReturned] =
    useState<NonNullable<ReturnType<typeof openWords>>["returned"]>();
  const restore = useEffectEvent(onReturn);
  const savedAfterLeaving = useEffectEvent((own: HTMLFormElement) =>
    onSavedAfterLeaving?.(own)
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
      if (kept?.returned) {
        for (
          let fold = own.closest("details");
          fold;
          fold = fold.parentElement?.closest("details") ?? null
        ) {
          fold.open = true;
        }
        restore(own, kept.request);
      }
    }
    return draft.current?.listen((clear, saved) => {
      if (clear) savedAfterLeaving(own);
      setReturned((notice) =>
        clear || !notice
          ? undefined
          : {
              ...notice,
              conflicts: notice.conflicts.filter(
                ({ name }) => !saved.has(name)
              ),
              unanswered: false,
              unavailable: notice.unavailable.filter(
                ({ name }) => !saved.has(name)
              ),
            }
      );
    });
  }, [action, enabled, form, writer]);

  return {
    returned,
    notice,
    hasRequest: Boolean(draft.current?.request),
    needsChoice: Boolean(returned?.conflicts.length),
    allowsSubmit() {
      if (!draft.current?.needsChoice) return true;
      notice.current?.focus();
      return false;
    },
    begin() {
      const settle = draft.current?.begin();
      if (settle)
        setReturned((notice) => notice && { ...notice, unanswered: true });
      return (saved: boolean) => {
        settle?.(saved);
        setReturned((notice) => notice && { ...notice, unanswered: false });
      };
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
}: {
  draft: ReturnType<typeof useKeptWords>;
  onClear?: () => void;
}) {
  if (!draft.returned) return null;
  const { conflicts, recordChanged, unanswered, unavailable } = draft.returned;
  return (
    <div
      className="scroll-my-24 space-y-2 text-sm"
      ref={draft.notice}
      tabIndex={-1}
    >
      <p role="status">
        What you filled in was kept.{" "}
        {unanswered
          ? "It was sent, but no answer came back. Look for it before sending again."
          : "It is not sent yet."}
        {recordChanged && !conflicts.length
          ? " The record has changed since you started editing."
          : ""}
      </p>
      {unanswered && draft.hasRequest ? (
        <p>Sending the same text again makes no second record.</p>
      ) : null}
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
              onClick={() => draft.choose(true)}
              type="button"
            >
              Use the current text
            </button>
            <button
              className={NOTICE_BUTTON}
              onClick={() => draft.choose(false)}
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

function FieldWords({
  fields,
}: {
  fields: { name: string; label: string; text: string }[];
}) {
  return (
    <dl className="space-y-2">
      {fields.map(({ name, label, text }) => (
        <div key={name}>
          <dt className="font-semibold">{label}</dt>
          <dd className="wrap-anywhere whitespace-pre-wrap">{text}</dd>
        </div>
      ))}
    </dl>
  );
}
