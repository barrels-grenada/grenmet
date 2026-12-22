"use client";

import { cancelPairingCodeAction } from "@/app/(console)/devices/actions";
import { RowAction } from "@/components/devices/row-action";
import { codeRowId } from "@/lib/push-agents";

/** The Cancel button of one unused pairing code. */
export function CancelCode({
  codeId,
  label,
  made,
}: {
  codeId: string;
  label: string;
  /** When the code was made, to tell two codes with one label apart. */
  made: string;
}) {
  return (
    <RowAction
      action={cancelPairingCodeAction}
      confirmLabel="Cancel code"
      description={`The code for ${label}, made ${made}, stops working, also where it is still on screen or written down. This cannot be undone.`}
      doneNotice="code-cancelled"
      fields={{ code_id: codeId }}
      rowId={codeRowId(codeId)}
      title={`Cancel the code for ${label}?`}
      triggerAriaLabel={`Cancel code for ${label}, made ${made}`}
      triggerLabel="Cancel code"
    />
  );
}
