"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { retryDelivery } from "@/app/desk/alerts/[id]/delivery-actions";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import type { DeskError } from "@/lib/desk/errors";
import { pageAccount } from "@/lib/desk/page-account";

/**
 * Asks the worker to try a failed channel again. It states only that the retry
 * was queued, never that anything was delivered.
 */
export function RetryDeliveryButton({
  alertId,
  channel,
  label,
}: {
  alertId: string;
  channel: string;
  label: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<DeskError | null>(null);

  function retry() {
    setError(null);
    startTransition(async () => {
      const result = await retryDelivery(alertId, channel, pageAccount());
      if (result.ok) router.refresh();
      else setError(result.error);
    });
  }

  return (
    <div className="space-y-1">
      <Button
        aria-label={`Retry ${label}`}
        disabled={pending}
        onClick={retry}
        size="sm"
        type="button"
        variant="outline"
      >
        {pending ? "Queuing…" : "Retry"}
      </Button>
      {error ? <DeskErrorNotice error={error} /> : null}
    </div>
  );
}
