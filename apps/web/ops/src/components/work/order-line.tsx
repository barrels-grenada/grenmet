import type { WorkOrderPublic } from "@barrelsgd/api-client";
import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CirclePause,
  CirclePlay,
  CircleX,
  TriangleAlert,
} from "lucide-react";
import { when } from "@/lib/report-format";
import { holder, isLate, PRIORITY_WORDS, STATUS_WORDS } from "@/lib/work/words";

const ICONS = {
  assigned: CirclePlay,
  cancelled: CircleX,
  closed: CircleCheck,
  done: CircleCheck,
  in_progress: CircleDot,
  open: CircleDashed,
  waiting: CirclePause,
};

/** State, lateness, priority and who has it: icons always with words. */
export function OrderLine({
  me,
  now,
  order,
}: Readonly<{ me: string; now: number; order: WorkOrderPublic }>) {
  const Icon = ICONS[order.status];
  const { priority = "normal" } = order;
  const who = holder(order, me);
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {isLate(order, now) ? (
        <span className="inline-flex items-center gap-1.5 font-medium">
          <TriangleAlert aria-hidden="true" className="size-4" />
          Late
        </span>
      ) : null}
      <span className="inline-flex items-center gap-1.5 font-medium">
        <Icon aria-hidden="true" className="size-4" />
        {STATUS_WORDS[order.status]}
      </span>
      {priority === "normal" ? null : <span>{PRIORITY_WORDS[priority]}</span>}
      {order.due_at ? <span>Due {when(order.due_at)}</span> : null}
      {who === "Yours" ? <strong>{who}</strong> : null}
      {who && who !== "Yours" ? <span>{who}</span> : null}
    </p>
  );
}
