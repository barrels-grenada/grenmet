"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cancelPairingCodeAction } from "@/app/(console)/devices/actions";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { StepUpForm } from "@/components/step-up-form";
import { PAIRING_CODE_CANCELLED } from "@/lib/push-agents";
import { STEP_UP_PROBLEM_TEXT } from "@/lib/step-up";

type Result = Awaited<ReturnType<typeof cancelPairingCodeAction>>;

export function UnusedCodeRow({
  canCancel,
  id,
  label,
  created,
  expires,
}: {
  canCancel: boolean;
  id: string;
  label: string;
  created: string;
  expires: string;
}) {
  const [result, setResult] = useState<Result | null>(null);
  const held = useRef<Result | null>(null);
  const dialogUp = useRef(false);
  const row = useRef<HTMLLIElement>(null);
  const cancelled = result?.status === "cancelled";

  useEffect(() => {
    if (cancelled && document.activeElement === document.body) {
      row.current?.focus();
    }
  }, [cancelled]);

  async function cancel(data: FormData) {
    setResult(null);
    let answer: Result;
    try {
      answer = await cancelPairingCodeAction(data);
    } catch (error) {
      unstable_rethrow(error);
      answer = {
        status: "failed",
        message:
          "We couldn't confirm the cancellation. Reload the page to check the list.",
      };
    }
    if (answer.status === "cancelled") {
      window.dispatchEvent(
        new CustomEvent(PAIRING_CODE_CANCELLED, { detail: id })
      );
    }
    if (dialogUp.current) held.current = answer;
    else setResult(answer);
  }

  return (
    <li
      className="focus-visible:ring-ring flex flex-wrap items-start justify-between gap-3 p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
      ref={row}
      tabIndex={-1}
    >
      <div className="min-w-0 space-y-1">
        <h3 className="font-medium wrap-anywhere">{label}</h3>
        <p className="text-sm">Made {created}.</p>
        {cancelled ? (
          <p className="text-sm" role="status">
            The pairing code is cancelled.
          </p>
        ) : (
          <p className="text-sm">Expires {expires}.</p>
        )}
      </div>
      {canCancel && !cancelled ? (
        <ConfirmActionDialog
          action={cancel}
          confirmLabel="Cancel code"
          description={`Made ${created}. The code stops working immediately. The device will need a new code.`}
          fields={{ code_id: id }}
          onClosed={() => {
            dialogUp.current = false;
            const answer = held.current;
            held.current = null;
            if (answer) window.setTimeout(() => setResult(answer), 0);
          }}
          onOpened={() => {
            dialogUp.current = true;
          }}
          title={`Cancel the code for ${label}?`}
          triggerAriaLabel={`Cancel code for ${label}, made ${created}`}
          triggerLabel="Cancel code"
        />
      ) : null}
      {result?.status === "failed" ? (
        <p className="text-destructive basis-full text-sm" role="alert">
          {result.message}
        </p>
      ) : null}
      {result?.status === "step-up" ? (
        <div className="basis-full space-y-2">
          <p className="text-sm" role="alert">
            {STEP_UP_PROBLEM_TEXT}
          </p>
          <StepUpForm attempt={result} onCancel={() => setResult(null)} />
        </div>
      ) : null}
    </li>
  );
}
