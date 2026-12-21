"use client";

import type { RefObject } from "react";
import { useEffect, useRef, useState, useTransition } from "react";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import type { DeskActionResult } from "@/lib/desk/actions";
import type { DeskError } from "@/lib/desk/errors";

interface SaveOptions {
  /** Where keyboard focus goes after a failed save. Read when the save ends. */
  focusAfterFailure: RefObject<HTMLElement | null>;
  /** Where keyboard focus goes after a save. Read when the save ends. */
  focusAfterSave: RefObject<HTMLElement | null>;
  /** Runs once, after a save. Form reset and router refresh belong here. */
  onSaved: () => void;
}

/**
 * The state of a form that saves one permanent entry: the save is in flight,
 * the last error, and whether the last save worked. Shared by the forms that
 * add a permanent record, so each form keeps the same rules.
 */
export function usePermanentSave({ maybeSaved }: { maybeSaved: DeskError }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<DeskError | null>(null);
  const [saved, setSaved] = useState(false);
  const focusNext = useRef<HTMLElement | null>(null);

  // The fieldset is disabled while saving, which drops keyboard focus to the
  // page body. Put it back once the controls are enabled again: a focus call
  // made any earlier would land on a disabled control.
  useEffect(() => {
    if (pending) return;
    focusNext.current?.focus();
    focusNext.current = null;
  }, [pending]);

  /** A check made before any save: the form shows it and sends nothing. */
  function refuse(next: DeskError) {
    setSaved(false);
    setError(next);
  }

  function save<T>(
    send: () => Promise<DeskActionResult<T>>,
    { onSaved, focusAfterSave, focusAfterFailure }: SaveOptions
  ) {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await send().catch(() => {
        // The connection dropped: the desk's error page would lose what was
        // typed. Failures on the server are already reported there.
        return { error: maybeSaved, ok: false } as const;
      });
      if (result.ok) {
        focusNext.current = focusAfterSave.current;
        setSaved(true);
        onSaved();
      } else {
        focusNext.current = focusAfterFailure.current;
        // No refresh here: with the service or the connection down it would
        // replace this page, and what was typed, with an error page.
        setError(
          result.error.kind === "unavailable" ? maybeSaved : result.error
        );
      }
    });
  }

  return { error, pending, refuse, save, saved };
}

/**
 * The status under a permanent-save form: the error, the "may already be
 * saved" link when the answer was lost, and a status line. The status line is
 * always on the page, so a screen reader hears the save announced.
 */
export function PermanentSaveStatus({
  alertId,
  checkText,
  error,
  maybeSaved,
  saved,
  savedText,
}: {
  alertId: string;
  /** Link text for the alert page in a new tab, shown after a lost answer. */
  checkText: string;
  error: DeskError | null;
  /** The notice shown after a lost answer. Compared by identity. */
  maybeSaved: DeskError;
  saved: boolean;
  savedText: string;
}) {
  return (
    <>
      <DeskErrorNotice error={error} />
      {error === maybeSaved ? (
        <a
          className="text-body-sm text-info inline-flex min-h-11 items-center underline"
          href={`/desk/alerts/${alertId}`}
          rel="noreferrer"
          target="_blank"
        >
          {checkText}
        </a>
      ) : null}
      <p className="text-body-sm" role="status">
        {saved ? savedText : null}
      </p>
    </>
  );
}
