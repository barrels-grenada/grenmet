"use client";

import { storesGetAccess } from "@barrelsgd/api-client";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { ClipboardEvent, FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage, isKeyConflict, isUnanswered } from "./api";

/** Save from a dialog, and say so when it is not known whether that worked. */
export function useSave({
  check,
  failure,
  onClose,
  success,
}: {
  /** What to look at before entering it anew: "the stock". */
  check: string;
  failure: string;
  onClose: () => void;
  success: string;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [unsure, setUnsure] = useState(false);
  const mutation = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
  });

  /** Next.js reloads the whole page, form included, when a refresh finds no network. */
  async function readAgain() {
    try {
      await storesGetAccess().unwrap();
      router.refresh();
    } catch {
      // Still no answer: the page keeps what it shows.
    }
  }

  async function save(run: () => Promise<unknown>) {
    setError("");
    try {
      await mutation.mutateAsync(run);
    } catch (caught) {
      const unanswered = isUnanswered(caught);
      setError(
        unanswered
          ? `We don't know if this was saved. Press again here, or check ${check} before you enter it anew.`
          : errorMessage(caught, failure)
      );
      if (unanswered || isKeyConflict(caught)) {
        setUnsure(true);
        await readAgain();
      }
      return;
    }
    toast.success(success);
    onClose();
    router.refresh();
  }

  function close() {
    onClose();
    if (unsure) void readAgain();
  }

  return { close, error, pending: mutation.isPending, save };
}

/** A browser cuts a pasted text at `maxLength` without a word. */
export function useCutNotice(maxLength: number) {
  const [cut, setCut] = useState(false);
  return {
    notice: cut ? (
      <p className="text-muted-foreground text-sm" role="status">
        Only the first {maxLength} characters fit, so the end was left out.
      </p>
    ) : null,
    /** The notice goes once most of the pasted text is gone, not at the first correction. */
    onInput(event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) {
      const undone =
        (event.nativeEvent as InputEvent).inputType === "historyUndo";
      if (undone || event.currentTarget.value.length < maxLength / 2) {
        setCut(false);
      }
    },
    onPaste(event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
      const field = event.currentTarget;
      const replaced = (field.selectionEnd ?? 0) - (field.selectionStart ?? 0);
      const pasted = event.clipboardData.getData("text").length;
      setCut(field.value.length - replaced + pasted > maxLength);
    },
  };
}
