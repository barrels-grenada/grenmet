"use client";

import { startAuthentication } from "@simplewebauthn/browser";
import { useEffect, useRef, useState } from "react";
import {
  errorBoxClass,
  noticeBoxClass,
  primaryButtonClass,
} from "@/components/form-styles";
import {
  describeStepUpAction,
  stepUpOptionsAction,
  stepUpVerifyAction,
} from "./actions";
import type { StepUpStage } from "./step-up-state";
import {
  FAILED_TEXT,
  MISSING_TEXT,
  readRequestId,
  SIGN_IN_TEXT,
} from "./step-up-state";

type Options = Parameters<typeof startAuthentication>[0]["optionsJSON"];

/**
 * The approval page of a passkey step-up (ADR-0082 decision 6). It names the app and
 * the action, runs `navigator.credentials.get` with the server's options on the
 * button press only, and sends the person back to the address the API stored.
 */
export function StepUpForm() {
  const [stage, setStage] = useState<StepUpStage>({ step: "loading" });
  const requestId = useRef<string | null>(null);

  useEffect(() => {
    const id = readRequestId(window.location.hash);
    requestId.current = id;
    if (!id) {
      setStage({ step: "missing" });
      return;
    }
    let live = true;
    describeStepUpAction(id)
      .then((info) => {
        if (!live) return;
        if (info.ok) {
          setStage({
            step: "ready",
            appLabel: info.appLabel,
            action: info.action,
          });
        } else {
          setStage(
            info.reason === "sign-in"
              ? { step: "sign-in" }
              : { step: "failed", message: FAILED_TEXT }
          );
        }
      })
      .catch(() => {
        if (live) setStage({ step: "failed", message: FAILED_TEXT });
      });
    return () => {
      live = false;
    };
  }, []);

  async function approve(appLabel: string, action: string | null) {
    const id = requestId.current;
    if (!id) return;
    setStage({ step: "working", appLabel, action });
    try {
      const started = await stepUpOptionsAction(id);
      if (!started.ok) {
        setStage(
          started.reason === "sign-in"
            ? { step: "sign-in" }
            : { step: "failed", message: FAILED_TEXT }
        );
        return;
      }
      const credential = await startAuthentication({
        optionsJSON: started.options as unknown as Options,
      });
      const done = await stepUpVerifyAction(id, { ...credential });
      if (done.ok) {
        setStage({ step: "done", returnUrl: done.returnUrl });
        window.location.assign(done.returnUrl);
        return;
      }
      setStage(
        done.reason === "sign-in"
          ? { step: "sign-in" }
          : { step: "failed", message: FAILED_TEXT }
      );
    } catch {
      // Cancelling the browser's passkey prompt ends here; the request is not reusable.
      setStage({ step: "failed", message: FAILED_TEXT });
    }
  }

  if (stage.step === "loading")
    return <p role="status">Checking the request…</p>;
  if (stage.step === "missing")
    return (
      <p className={errorBoxClass} role="alert">
        {MISSING_TEXT}
      </p>
    );
  if (stage.step === "sign-in")
    return (
      <p className={errorBoxClass} role="alert">
        {SIGN_IN_TEXT}
      </p>
    );
  if (stage.step === "failed")
    return (
      <p className={errorBoxClass} role="alert">
        {stage.message}
      </p>
    );
  if (stage.step === "done")
    return (
      <p className={noticeBoxClass} role="status">
        Approved. Taking you back to the admin console.
      </p>
    );

  return (
    <div className="space-y-4">
      <p className={noticeBoxClass}>
        <strong>{stage.appLabel}</strong> asks you to approve:{" "}
        {stage.action ?? "a high-impact admin action"}. Approve it only if you
        started this just now.
      </p>
      <button
        className={primaryButtonClass}
        disabled={stage.step === "working"}
        onClick={() => approve(stage.appLabel, stage.action)}
        type="button"
      >
        Approve with your passkey
      </button>
    </div>
  );
}
