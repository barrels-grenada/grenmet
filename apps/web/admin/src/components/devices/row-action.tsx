"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { StepUpForm } from "@/components/step-up-form";
import type { RowResult } from "@/lib/push-agents";
import { DEVICE_NOTICES } from "@/lib/push-agents";
import { STEP_UP_PROBLEM_TEXT } from "@/lib/step-up";

/** How the action ended, at the row it was taken on. */
function Outcome({
  onCancel,
  result,
}: {
  onCancel: () => void;
  result: RowResult;
}) {
  if (result.notice === "step-up-required") {
    return (
      <div className="basis-full space-y-2">
        <p className="rounded-md border px-3 py-2 text-sm" role="alert">
          Problem: {STEP_UP_PROBLEM_TEXT}
        </p>
        <StepUpForm attempt={result} onCancel={onCancel} />
      </div>
    );
  }
  const done =
    result.notice === "device-revoked" || result.notice === "code-cancelled";
  return (
    <p
      className={
        done ? "basis-full text-sm" : "text-destructive basis-full text-sm"
      }
      role={done ? "status" : "alert"}
    >
      {DEVICE_NOTICES[result.notice]}
    </p>
  );
}

/**
 * A confirmed action on one row of a list, with its step-up and its outcome. The
 * row keeps the outcome and takes the focus once the button has gone.
 */
export function RowAction({
  action,
  done,
  doneNotice,
  rowId,
  ...dialog
}: {
  action: (data: FormData) => Promise<RowResult>;
  /** The list already shows the action as taken. */
  done?: boolean;
  /** The answer that means it has been, where the list is not read again. */
  doneNotice?: RowResult["notice"];
  rowId: string;
  confirmLabel: string;
  description: string;
  fields: Record<string, string>;
  title: string;
  triggerAriaLabel: string;
  triggerLabel: string;
}) {
  const [result, setResult] = useState<RowResult | null>(null);
  // The code form waits for the dialog to close, or the dialog takes its focus.
  const held = useRef<RowResult | null>(null);
  const sent = useRef(false);
  const closing = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(closing.current), []);
  // The dialog stays until it has closed, even once the row is revoked: unmounted
  // mid-close, it sends the focus to another device's button.
  const [dialogUp, setDialogUp] = useState(false);
  const finished = done || (result !== null && result.notice === doneNotice);
  const gone = finished && !dialogUp;

  // The button leaves the row once revoked and takes the focus with it. Only then:
  // focus the person has put elsewhere stays there.
  useEffect(() => {
    if (!(gone && sent.current)) return;
    const timer = window.setTimeout(() => {
      if (document.activeElement === document.body) {
        document.getElementById(rowId)?.focus();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [rowId, gone]);

  async function run(data: FormData) {
    sent.current = true;
    setResult(null);
    try {
      const answer = await action(data);
      if (answer.notice === "step-up-required") held.current = answer;
      else setResult(answer);
    } catch (error) {
      // A redirect to sign in must still happen.
      unstable_rethrow(error);
      setResult({ notice: "device-unconfirmed" });
    }
  }

  // A tick after the close: the dialog first gives the focus back to the button, then
  // the code form takes it, and Cancel returns it to that button.
  function afterClose() {
    const answer = held.current;
    held.current = null;
    closing.current = window.setTimeout(() => {
      setDialogUp(false);
      if (answer) setResult(answer);
    }, 0);
  }

  return (
    <>
      {gone ? null : (
        <ConfirmActionDialog
          {...dialog}
          action={run}
          onClosed={afterClose}
          onOpened={() => setDialogUp(true)}
        />
      )}
      {result ? (
        <Outcome onCancel={() => setResult(null)} result={result} />
      ) : null}
    </>
  );
}
