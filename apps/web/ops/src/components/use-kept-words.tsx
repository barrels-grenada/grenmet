"use client";

import type { RefObject } from "react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useWriter } from "@/components/writer";
import { openWords } from "@/lib/kept-words";

export function useKeptWords(
  form: RefObject<HTMLFormElement | null>,
  action: string,
  enabled: boolean,
  onReturn: (form: HTMLFormElement, request?: string | null) => void
) {
  const writer = useWriter();
  const draft = useRef<ReturnType<typeof openWords>>(undefined);
  const opened = useRef("");
  const [returned, setReturned] = useState<"restored" | "changed">();
  const restore = useEffectEvent(onReturn);
  useEffect(() => {
    const own = form.current;
    if (!(enabled && writer && own)) {
      draft.current = undefined;
      opened.current = "";
      return;
    }
    const scope = JSON.stringify([action, writer]);
    if (opened.current === scope) return;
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
  }, [action, enabled, form, writer]);

  return {
    returned,
    keep: () => draft.current?.keep(),
    drop() {
      draft.current?.drop();
      setReturned(undefined);
    },
    saved(restart = false) {
      if (restart) draft.current?.restart();
      else {
        draft.current?.drop();
        draft.current = undefined;
      }
      setReturned(undefined);
    },
  };
}

export function KeptWordsNotice({ changed }: { changed: boolean }) {
  return (
    <>
      What you filled in was kept. It is not sent yet.
      {changed
        ? " A field you edited has changed on the page. Compare with the current record before sending."
        : ""}
    </>
  );
}
