"use client";

import { revokeDeviceAction } from "@/app/(console)/devices/actions";
import { RowAction } from "@/components/devices/row-action";
import { deviceRowId } from "@/lib/push-agents";

/**
 * The Revoke button of one device; it leaves once the device is revoked. Labels are
 * free text and can repeat, so the confirm step also names the organisation and the
 * token.
 */
export function RevokeDevice({
  deviceId,
  label,
  organisationName,
  revoked,
  tokenPrefix,
}: {
  deviceId: string;
  label: string;
  organisationName: string;
  revoked: boolean;
  tokenPrefix: string;
}) {
  return (
    <RowAction
      action={revokeDeviceAction}
      confirmLabel="Revoke device"
      description={
        <>
          <span className="block">Organisation: {organisationName}</span>
          <span className="block">
            Token: <span className="font-mono">{tokenPrefix}</span>
          </span>
          <span className="mt-2 block">
            It is refused from its next call. To connect it again, pair it with
            a new code. This cannot be undone.
          </span>
        </>
      }
      done={revoked}
      doneNotice="device-revoked"
      fields={{ device_id: deviceId }}
      rowId={deviceRowId(deviceId)}
      title={`Revoke ${label}?`}
      triggerAriaLabel={`Revoke ${label}`}
      triggerLabel="Revoke"
    />
  );
}
