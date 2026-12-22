"use client";

import { unstable_rethrow } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { StepUpForm } from "@/components/step-up-form";
import type { DeviceNoticeCode, RowResult } from "@/lib/push-agents";
import { DEVICE_NOTICES } from "@/lib/push-agents";
import { STEP_UP_PROBLEM_TEXT } from "@/lib/step-up";

/** How the action ended, at its own row. */
function Outcome({
  doneNotice,
  onCancel,
  result,
}: {
  doneNotice: DeviceNoticeCode;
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
  const done = result.notice === doneNotice;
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
 * The one button of a list row that ends something (revoke a device, cancel a code),
 * with its confirm step and its outcome. It stays in the row once that is done,
 * without the button.
 */
export function RowAction({
  action,
  confirmLabel,
  description,
  done,
  doneNotice,
  fields,
  onDone,
  rowId,
  title,
  triggerAriaLabel,
  triggerLabel,
}: {
  action: (data: FormData) => Promise<RowResult>;
  confirmLabel: string;
  description: ReactNode;
  /** The row says it is over: the button leaves once the dialog has closed. */
  done: boolean;
  /** The one notice that means it worked. */
  doneNotice: DeviceNoticeCode;
  fields: Record<string, string>;
  /** Runs when the action answers with `doneNotice`. */
  onDone?: () => void;
  /** The row takes the focus when the button that had it leaves. */
  rowId: string;
  title: string;
  triggerAriaLabel: string;
  triggerLabel: string;
}) {
  const [result, setResult] = useState<RowResult | null>(null);
  // The code form waits for the dialog to close, or the dialog takes its focus.
  const held = useRef<RowResult | null>(null);
  const sent = useRef(false);
  // The dialog stays until it has closed, even once the row is over: unmounted
  // mid-close, it sends the focus to another row's button.
  const [dialogUp, setDialogUp] = useState(false);
  const gone = done && !dialogUp;
  const closing = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(closing.current), []);

  // The button leaves the row and takes the focus with it. Only then: focus the
  // person has put elsewhere stays there.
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
      if (answer.notice === "step-up-required") {
        held.current = answer;
        return;
      }
      setResult(answer);
      if (answer.notice === doneNotice) onDone?.();
    } catch (error) {
      // A redirect to sign in must still happen.
      unstable_rethrow(error);
      setResult({ notice: "unconfirmed" });
    }
  }

  // A tick after the close: the dialog first gives the focus back to the button, then
  // the code form takes it, and Cancel returns it to that button.
  function afterClose() {
    const answer = held.current;
    held.current = null;
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => {
      setDialogUp(false);
      if (answer) setResult(answer);
    }, 0);
  }

  return (
    <>
      {gone ? null : (
        <ConfirmActionDialog
          action={run}
          confirmLabel={confirmLabel}
          description={description}
          fields={fields}
          onClosed={afterClose}
          onOpened={() => {
            window.clearTimeout(closing.current);
            setDialogUp(true);
          }}
          title={title}
          triggerAriaLabel={triggerAriaLabel}
          triggerLabel={triggerLabel}
        />
      )}
      {result ? (
        <Outcome
          doneNotice={doneNotice}
          onCancel={() => setResult(null)}
          result={result}
        />
      ) : null}
    </>
  );
}
