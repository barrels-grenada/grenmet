"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { ScanLine } from "lucide-react";
import { useState } from "react";
import { SIGN_IN_REQUIRED } from "@/data/action-result";
import type { OpenScanResult } from "@/data/scan-actions";
import { openScan } from "@/data/scan-actions";
import { COULDNT_OPEN_SCAN } from "@/data/scan-messages";
import { goToScan, goToSignIn } from "@/lib/navigation";
import { reportError } from "@/lib/report-error";

/**
 * "Open Scan" on an event's door page: asks the server for a single-use link
 * and opens Scan with it. If the API refuses this member the door-scanning key,
 * the button is replaced by the reason, so nobody keeps pressing it.
 */
export function OpenScan({
  listingId,
  returnTo,
}: {
  listingId: string;
  returnTo: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  async function open() {
    if (pending) {
      return;
    }
    setPending(true);
    setError(null);
    const result = await openScan(listingId).catch(
      (thrown: unknown): OpenScanResult => {
        reportError(thrown, "events-open-scan");
        return { ok: false, error: COULDNT_OPEN_SCAN };
      }
    );
    if (result.ok) {
      goToScan(result.grantLink);
      return;
    }
    setPending(false);
    if (result.error === SIGN_IN_REQUIRED) {
      goToSignIn(returnTo);
      return;
    }
    setError(result.error);
    setForbidden(result.forbidden === true);
  }

  return (
    <div className="space-y-2 print:hidden">
      {forbidden ? null : (
        <Button disabled={pending} onClick={open} type="button">
          <ScanLine aria-hidden className="size-4" />
          {pending ? "Opening Scan…" : "Open Scan"}
        </Button>
      )}
      {error ? (
        <p className="text-caption text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
