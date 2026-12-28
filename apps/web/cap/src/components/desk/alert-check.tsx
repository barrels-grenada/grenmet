"use client";

import type { CapValidationResult } from "@barrelsgd/api-client";
import { capValidateAlert } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useEffect, useState } from "react";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import { checkWords } from "@/lib/desk/check-words";
import type { DeskError } from "@/lib/desk/errors";
import { describeDeskError, mustKeepPage } from "@/lib/desk/errors";

/** The rules look at the clock (an expiry in the past), so a result gets old. */
const OLD_AFTER_MS = 10 * 60_000;

type Answer =
  | { readonly error: DeskError; readonly key: string }
  | { readonly key: string; readonly result: CapValidationResult };

export interface AlertCheck {
  readonly again: () => void;
  /** Why no step can be taken yet; null once the check has passed. */
  readonly blocked: string | null;
  readonly error: DeskError | null;
  readonly old: boolean;
  readonly result: CapValidationResult | null;
}

/**
 * Checks the saved warning by itself, on opening and for every new `version`
 * (a save or a change of state). An answer for an older version is dropped.
 * Publishing is checked again by the API, so an old result only offers a new
 * check; it does not hold a warning back.
 */
export function useAlertCheck(
  alertId: string,
  version: string,
  enabled: boolean
): AlertCheck {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [oldKey, setOldKey] = useState<string | null>(null);
  const key = `${version}#${attempt}`;

  useEffect(() => {
    if (!enabled) return;
    let dropped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      try {
        const result = await capValidateAlert({
          path: { alert_id: alertId },
        }).unwrap();
        if (dropped) return;
        setAnswer({ key, result });
        timer = setTimeout(() => setOldKey(key), OLD_AFTER_MS);
      } catch (caught) {
        if (!dropped) setAnswer({ error: describeDeskError(caught), key });
      }
    }
    // check() puts its own failure on the screen.
    void check();
    return () => {
      dropped = true;
      clearTimeout(timer);
    };
  }, [alertId, enabled, key]);

  const current = answer?.key === key ? answer : null;
  const result = current && "result" in current ? current.result : null;
  const error = current && "error" in current ? current.error : null;
  let blocked: string | null = "Checking the warning";
  if (error) blocked = "The check did not run. Press Check again";
  else if (result) {
    blocked = result.is_valid ? null : "Fix the problems above first";
  }
  return {
    again: () => setAttempt((count) => count + 1),
    blocked,
    error,
    old: oldKey === key,
    result,
  };
}

/** A check that did not run is not a statement about the warning. */
function notRun(error: DeskError): DeskError {
  // The check runs by itself after a step that was done: "Not done" would then be
  // read as that step.
  if (mustKeepPage(error))
    return {
      ...error,
      title: error.title.replace("Not done", "The check was not made"),
    };
  return error.kind === "session"
    ? {
        ...error,
        title: error.title.replace(
          "so this was not done",
          "so the check was not made"
        ),
      }
    : {
        ...error,
        title:
          "The check could not run. This says nothing about the warning itself.",
      };
}

export function AlertCheckResult({ check }: { readonly check: AlertCheck }) {
  const { error, old, result } = check;
  return (
    <div className="text-body-sm space-y-2">
      <div className="space-y-1" role="status">
        {result || error ? null : (
          <p className="text-muted-foreground">Checking the warning…</p>
        )}
        {result ? (
          <>
            <p className="font-semibold">
              {result.is_valid ? "Validation passed." : "Validation failed."}
            </p>
            <ul className="list-disc pl-5">
              {checkWords(result.errors ?? []).map((text) => (
                <li className="text-destructive" key={`e-${text}`}>
                  Error: {text}
                </li>
              ))}
              {checkWords(result.warnings ?? []).map((text) => (
                <li key={`w-${text}`}>Warning: {text}</li>
              ))}
            </ul>
            {old ? <p>This check is more than 10 minutes old.</p> : null}
          </>
        ) : null}
      </div>
      <DeskErrorNotice error={error ? notRun(error) : null} />
      {error || old || result?.is_valid === false ? (
        <Button onClick={check.again} type="button" variant="outline">
          Check again
        </Button>
      ) : null}
    </div>
  );
}
