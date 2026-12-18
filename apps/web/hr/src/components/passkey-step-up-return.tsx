"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { redeemPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import {
  PASSKEY_FAILED_MESSAGE,
  PASSKEY_PENDING_KEY,
  safeReturnPath,
} from "@/lib/hr-passkey-step-up-shared";

/**
 * Where the auth site sends the person back after a passkey step-up. If this browser
 * sent one (the flag the "Use your passkey" button sets), it redeems the request once
 * and returns to the payroll screen that asked, which reads again. It never repeats
 * the read itself.
 */
export function PasskeyStepUpReturn() {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  // Strict Mode runs effects twice; a request can be redeemed only once.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) {
      return;
    }
    const pending = window.sessionStorage.getItem(PASSKEY_PENDING_KEY);
    if (pending === null) {
      return;
    }
    started.current = true;
    window.sessionStorage.removeItem(PASSKEY_PENDING_KEY);
    redeemPasskeyStepUpAction()
      .then((outcome) => {
        if (outcome === "verified") {
          router.replace(safeReturnPath(pending) as Route);
        } else if (outcome === "failed") {
          setFailed(true);
        }
      })
      .catch(() => setFailed(true));
  }, [router]);

  return failed ? (
    <p className="rounded-md border px-3 py-2 text-sm" role="alert">
      Problem: {PASSKEY_FAILED_MESSAGE}
    </p>
  ) : null;
}
