"use client";

import { revokeDeviceAction } from "@/app/(console)/devices/actions";
import { RowAction } from "@/components/devices/row-action";
import { deviceRowId } from "@/lib/push-agents";

/** The Revoke button of one device; it goes once the device is revoked. */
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
  return (
    <RowAction
      action={revokeDeviceAction}
      confirmLabel="Revoke device"
      description={`${label} (token ${tokenPrefix}) is refused from its next call. To connect it again, pair it with a new code. This cannot be undone.`}
      done={revoked}
      fields={{ device_id: deviceId }}
      rowId={deviceRowId(deviceId)}
      title={`Revoke ${label}?`}
      triggerAriaLabel={`Revoke ${label}`}
      triggerLabel="Revoke"
    />
  );
}
