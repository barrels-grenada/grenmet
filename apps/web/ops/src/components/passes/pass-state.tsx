import type { AccessPassPublic, PassStatus } from "@barrelsgd/api-client";
import {
  Archive,
  CircleHelp,
  Hourglass,
  IdCard,
  OctagonX,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { grenadaToday } from "@/lib/log-day";
import { STATUS_WORDS } from "@/lib/passes/words";
import { longDay } from "@/lib/report-format";

const ICONS: Record<PassStatus, typeof IdCard> = {
  approved: Hourglass,
  changes_requested: Undo2,
  expired: Archive,
  issued: IdCard,
  lost: CircleHelp,
  refused: OctagonX,
  replaced: Archive,
  returned: Archive,
  revoked: OctagonX,
  submitted: Hourglass,
};

/** The nightly job can be late, so an issued pass also reads its own last day. */
export const stateOf = (pass: AccessPassPublic): PassStatus =>
  pass.status === "issued" && pass.valid_to && pass.valid_to < grenadaToday()
    ? "expired"
    : pass.status;

/** Where a pass stands, in words with an icon. */
export function PassState({ pass }: Readonly<{ pass: AccessPassPublic }>) {
  const state = stateOf(pass);
  const Icon = ICONS[state];
  return (
    <div className="space-y-1">
      <p className="inline-flex items-center gap-1.5 font-semibold">
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        {STATUS_WORDS[state]}
      </p>
      <p className="break-words">
        {pass.level}
        {pass.number ? `, card ${pass.number}` : ""}
      </p>
      {pass.valid_from && pass.valid_to ? (
        <p>
          {longDay(pass.valid_from)} to {longDay(pass.valid_to)}
        </p>
      ) : null}
      {pass.valid_to && !pass.valid_from ? (
        <p>Approved until {longDay(pass.valid_to)}</p>
      ) : null}
      {pass.left && pass.status === "issued" ? (
        <p className="flex items-center gap-1.5">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          Not valid: the holder is no longer in this organisation
        </p>
      ) : null}
      {pass.to_collect ? <p>The card has not been handed in.</p> : null}
      {pass.reason ? (
        <p className="break-words whitespace-pre-wrap">Reason: {pass.reason}</p>
      ) : null}
    </div>
  );
}
