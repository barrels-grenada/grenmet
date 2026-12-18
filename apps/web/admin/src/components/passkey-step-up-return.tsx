"use client";

import { useEffect, useRef, useState } from "react";
import { redeemPasskeyStepUpAction } from "@/app/(console)/step-up-actions";
import type { StepUpFormState } from "@/lib/step-up";
import { PASSKEY_PENDING_KEY, stepUpMessage } from "@/lib/step-up";

/**
 * Where the auth site sends the person back after a passkey step-up. If this browser
 * sent one (the flag the "Use your passkey" button sets), it redeems the request once
 * and says the result in words. It never repeats the action that needed the step-up.
 */
export function PasskeyStepUpReturn() {
  const [result, setResult] = useState<StepUpFormState | null>(null);
  // Strict Mode runs effects twice; a request can be redeemed only once.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    if (window.sessionStorage.getItem(PASSKEY_PENDING_KEY) !== "1") return;
    started.current = true;
    window.sessionStorage.removeItem(PASSKEY_PENDING_KEY);
    redeemPasskeyStepUpAction()
      .then(setResult)
      .catch(() => setResult({ outcome: "failed" }));
  }, []);

  if (!result || result.outcome === "idle") return null;
  const verified = result.outcome === "verified";
  const message = stepUpMessage(result);
  return (
    <p
      className="rounded-md border px-3 py-2 text-sm"
      role={verified ? "status" : "alert"}
    >
      {verified ? message : `Problem: ${message}`}
    </p>
  );
}
