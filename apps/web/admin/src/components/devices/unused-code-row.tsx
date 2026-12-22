"use client";

import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { useState } from "react";
import { cancelPairingCodeAction } from "@/app/(console)/devices/actions";
import { RowAction } from "@/components/devices/row-action";
import { announceCancelledCode, codeRowId } from "@/lib/push-agents";

/**
 * One unused pairing code. After a cancel the list is not read again: the row would
 * leave while its dialog closes and take the answer with it. The row says it is
 * cancelled and goes on the next refresh.
 */
export function UnusedCodeRow({
  canCancel,
  codeId,
  label,
  made,
  organisationName,
  until,
}: {
  canCancel: boolean;
  codeId: string;
  label: string;
  /** When the code was made and stops working, in words: Grenada time. */
  made: string;
  organisationName: string;
  until: string;
}) {
  const [cancelled, setCancelled] = useState(false);
  return (
    <li
      className="focus-visible:ring-ring flex flex-wrap items-start justify-between gap-3 p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
      id={codeRowId(codeId)}
      tabIndex={-1}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 font-medium wrap-anywhere">{label}</h3>
          <Badge variant="outline">{cancelled ? "Cancelled" : "Unused"}</Badge>
        </div>
        <p className="text-sm">
          Made {made}.{cancelled ? null : ` Works until ${until}.`}
        </p>
      </div>
      {canCancel ? (
        <RowAction
          action={cancelPairingCodeAction}
          confirmLabel="Cancel code"
          description={
            <>
              <span className="block">Organisation: {organisationName}</span>
              <span className="block">Made: {made}</span>
              <span className="mt-2 block">
                The code stops working at once, also where it is written down. A
                device then needs a new code. This cannot be undone.
              </span>
            </>
          }
          done={cancelled}
          doneNotice="code-cancelled"
          fields={{ code_id: codeId }}
          onDone={() => {
            setCancelled(true);
            announceCancelledCode(codeId);
          }}
          rowId={codeRowId(codeId)}
          title={`Cancel the code for ${label}?`}
          triggerAriaLabel={`Cancel code for ${label}, made ${made}`}
          triggerLabel="Cancel code"
        />
      ) : null}
    </li>
  );
}
