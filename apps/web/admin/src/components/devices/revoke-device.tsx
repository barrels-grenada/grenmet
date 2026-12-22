"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { revokeDeviceAction } from "@/app/(console)/devices/actions";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
  DEVICE_NOTICES,
  deviceRowId,
  LIST_HEADING_ID,
} from "@/lib/push-agents";

/** The Revoke button of one device, with its confirm step. */
export function RevokeDevice({
  deviceId,
  label,
  organisationId,
  page,
  tokenPrefix,
}: {
  deviceId: string;
  label: string;
  organisationId: string;
  page: number;
  tokenPrefix: string;
}) {
  const [unconfirmed, setUnconfirmed] = useState(false);
  const sent = useRef(false);

  // Once revoked, this button leaves the row and would take the focus with it.
  useEffect(
    () => () => {
      if (!sent.current) return;
      window.setTimeout(() => {
        const target =
          document.getElementById(deviceRowId(deviceId)) ??
          document.getElementById(LIST_HEADING_ID);
        target?.focus();
      }, 0);
    },
    [deviceId]
  );

  async function revoke(data: FormData) {
    sent.current = true;
    setUnconfirmed(false);
    try {
      await revokeDeviceAction(data);
    } catch (error) {
      // A redirect must still happen.
      unstable_rethrow(error);
      setUnconfirmed(true);
    }
  }

  return (
    <div className="space-y-2">
      <ConfirmActionDialog
        action={revoke}
        confirmLabel="Revoke device"
        description={`${label} (token ${tokenPrefix}) is refused from its next call. To connect it again, pair it with a new code. This cannot be undone.`}
        fields={{
          device_id: deviceId,
          organisation_id: organisationId,
          page: String(page),
        }}
        title={`Revoke ${label}?`}
        triggerAriaLabel={`Revoke ${label}`}
        triggerLabel="Revoke"
      />
      {unconfirmed ? (
        <p className="text-destructive max-w-xs text-sm" role="alert">
          {DEVICE_NOTICES["device-unconfirmed"]}
        </p>
      ) : null}
    </div>
  );
}
