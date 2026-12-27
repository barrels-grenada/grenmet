"use client";

import type { RecoverHourResult } from "@barrelsgd/api-client";
import { eregisterRecoverMissingHour } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useEregisterCan } from "@/components/wxproducts/eregister-access";
import { useAccountClient } from "@/lib/page-account-client";

interface Notice {
  kind: "ok" | "info" | "error";
  text: string;
}

const OUTCOME_TEXT: Record<RecoverHourResult["outcome"], string> = {
  already_sent: "Already queued or sent. Nothing repeated.",
  not_accepted:
    "A report exists but is not accepted. Accept it in the register.",
  nothing_found: "Nothing found: the register has no report for this hour.",
  too_old: "More than 7 days back: not recovered here.",
  queued: "Found an accepted report and queued it for WIS2.",
};

/** What a refused or failed call means to the person pressing the button. */
export function failureText(status: number | undefined): string {
  if (status === 403) return "Your account cannot recover hours.";
  if (status === 409)
    return "Another check for this station is running, or WIS2 refused the hour. Try again shortly.";
  if (status === 422) return "This hour cannot be checked.";
  return "The check failed. Try again.";
}

/**
 * Checks one hour and recovers it when the register holds an accepted report. The
 * server re-checks the key, takes the one-check-per-station lock and never queues
 * a hour twice; the button is hidden without the key and needs scripts (the table
 * beside it reads without them).
 */
export function RecoverButton({ hour }: { hour: string }) {
  const can = useEregisterCan();
  const router = useRouter();
  const client = useAccountClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  if (!can("eregister.missing_hours.recover")) return null;

  async function run() {
    setBusy(true);
    setNotice(null);
    try {
      const result = await eregisterRecoverMissingHour({
        body: { hour, station_id: "78958" },
        client,
        throwOnError: false,
      });
      if (result.data) {
        const outcome = result.data.outcome;
        setNotice({
          kind: outcome === "queued" ? "ok" : "info",
          text: OUTCOME_TEXT[outcome],
        });
        if (outcome === "queued") router.refresh();
      } else {
        setNotice({
          kind: "error",
          text: failureText(result.response?.status),
        });
      }
    } catch {
      setNotice({ kind: "error", text: failureText(undefined) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1">
      <Button disabled={busy} onClick={run} size="sm" type="button">
        {busy ? "Checking…" : "Check and recover"}
      </Button>
      {notice ? (
        <p
          className={
            notice.kind === "error"
              ? "text-destructive"
              : "text-muted-foreground"
          }
          role={notice.kind === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
