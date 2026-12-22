"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { revokeDeviceAction } from "@/app/(console)/devices/actions";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { StepUpForm } from "@/components/step-up-form";
import type { RevokeResult } from "@/lib/push-agents";
import { DEVICE_NOTICES, deviceRowId } from "@/lib/push-agents";
import { STEP_UP_PROBLEM_TEXT } from "@/lib/step-up";

/** How the revoke ended, at the device's own row. */
function Outcome({
  onCancel,
  result,
}: {
  onCancel: () => void;
  result: RevokeResult;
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
  const done = result.notice === "device-revoked";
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
 * The Revoke button of one device, with its confirm step and its outcome. It stays
 * in the row once the device is revoked, without the button.
 */
export function RevokeDevice({
  deviceId,
  label,
  revoked,
  tokenPrefix,
}: {
  deviceId: string;
  label: string;
  revoked: boolean;
  tokenPrefix: string;
}) {
  const [result, setResult] = useState<RevokeResult | null>(null);
  // The code form waits for the dialog to close, or the dialog takes its focus.
  const held = useRef<RevokeResult | null>(null);
  const sent = useRef(false);
  // The dialog stays until it has closed, even once the row is revoked: unmounted
  // mid-close, it sends the focus to another device's button.
  const [dialogUp, setDialogUp] = useState(false);
  const gone = revoked && !dialogUp;

  // The button leaves the row once revoked and takes the focus with it. Only then:
  // focus the person has put elsewhere stays there.
  useEffect(() => {
    if (!(gone && sent.current)) return;
    const timer = window.setTimeout(() => {
      if (document.activeElement === document.body) {
        document.getElementById(deviceRowId(deviceId))?.focus();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [deviceId, gone]);

  async function revoke(data: FormData) {
    sent.current = true;
    setResult(null);
    try {
      const answer = await revokeDeviceAction(data);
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
    window.setTimeout(() => {
      setDialogUp(false);
      if (answer) setResult(answer);
    }, 0);
  }

  return (
    <>
      {gone ? null : (
        <ConfirmActionDialog
          action={revoke}
          confirmLabel="Revoke device"
          description={`${label} (token ${tokenPrefix}) is refused from its next call. To connect it again, pair it with a new code. This cannot be undone.`}
          fields={{ device_id: deviceId }}
          onClosed={afterClose}
          onOpened={() => setDialogUp(true)}
          title={`Revoke ${label}?`}
          triggerAriaLabel={`Revoke ${label}`}
          triggerLabel="Revoke"
        />
      )}
      {result ? (
        <Outcome onCancel={() => setResult(null)} result={result} />
      ) : null}
    </>
  );
}
