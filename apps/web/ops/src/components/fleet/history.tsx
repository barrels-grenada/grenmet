import type {
  CheckPublic,
  DefectPublic,
  Point,
  VehicleEventPublic,
} from "@barrelsgd/api-client";
import { AskForOrder, Repair } from "@/components/fleet/steps";
import {
  ANSWER_WORDS,
  DATE_WORDS,
  EVENT_WORDS,
  ORDER_WORDS,
  RESULT_WORDS,
  TEXT_WORDS,
} from "@/lib/fleet/words";
import { shortDay, when } from "@/lib/report-format";

const by = (name: string | null | undefined) => (name ? ` by ${name}` : "");
const day = (value: string | null) => (value ? shortDay(value) : "no date");

/** The label of a point; its key when the list no longer has it. */
export const labelOf = (points: Point[], key: string) =>
  points.find((point) => point.key === key)?.label ?? key;

/** The states of a request that may be made again (`fleet/work_orders.py`). */
const MAY_ASK: ReadonlySet<string> = new Set([
  "not_asked",
  "refused",
  "cancelled",
]);

function orderOf(fault: DefectPublic): string {
  const words = Object.hasOwn(ORDER_WORDS, fault.work_order_status)
    ? ORDER_WORDS[fault.work_order_status]
    : fault.work_order_status;
  return fault.work_order_number
    ? `Work order ${fault.work_order_number}: ${words}`
    : `Work order: ${words}`;
}

export function Faults({
  api,
  can,
  faults,
}: Readonly<{
  api: string;
  can: ReadonlySet<string>;
  faults: DefectPublic[];
}>) {
  if (faults.length === 0) return <p>No fault is open.</p>;
  return (
    <ul className="divide-y">
      {faults.map((fault) => (
        <li className="space-y-1 py-4" key={fault.id}>
          <p className="font-medium break-words">
            {fault.point_label ?? "Reported fault"}
            {fault.safety ? " (stops the vehicle)" : ""}
          </p>
          <p className="break-words whitespace-pre-wrap">{fault.note}</p>
          <p className="text-muted-foreground">
            Reported {when(fault.reported_at)}
            {by(fault.reported_by_name)}
          </p>
          <p className="text-muted-foreground">{orderOf(fault)}</p>
          <div className="flex flex-wrap items-start gap-3 pt-2">
            {can.has("fleet.defects.order") &&
            MAY_ASK.has(fault.work_order_status) ? (
              <AskForOrder api={api} fault={fault.id} />
            ) : null}
            {can.has("fleet.defects.repair") ? (
              <Repair api={api} fault={fault.id} />
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Checks({
  checks,
  points,
}: Readonly<{ checks: CheckPublic[]; points: Point[] }>) {
  if (checks.length === 0) return <p>It was never checked here.</p>;
  return (
    <ul className="divide-y">
      {checks.map((check) => (
        <li className="space-y-1 py-4" key={check.id}>
          <p className="font-medium">
            {RESULT_WORDS[check.result]}, {when(check.effective_at)}
            {by(check.checked_by_name)}
          </p>
          {check.odometer_km === null ? null : <p>{check.odometer_km} km</p>}
          {check.answers
            .filter(({ answer }) => answer !== "ok")
            .map(({ answer, key, remark }) => (
              <p className="break-words" key={key}>
                {labelOf(points, key)}: {ANSWER_WORDS[answer].toLowerCase()}
                {remark ? `, ${remark}` : ""}
              </p>
            ))}
          {check.note ? (
            <p className="break-words whitespace-pre-wrap">{check.note}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function changeOf(event: VehicleEventPublic) {
  const { date_field, new_date, new_text, old_date, old_text } = event;
  if (event.text_field && Object.hasOwn(TEXT_WORDS, event.text_field)) {
    const name = TEXT_WORDS[event.text_field as keyof typeof TEXT_WORDS];
    return `${name}: from ${old_text || "nothing"} to ${new_text || "nothing"}`;
  }
  if (!(date_field && Object.hasOwn(DATE_WORDS, date_field))) return null;
  const name = DATE_WORDS[date_field as keyof typeof DATE_WORDS];
  return `${name}: from ${day(old_date)} to ${day(new_date)}`;
}

export function Events({ events }: Readonly<{ events: VehicleEventPublic[] }>) {
  if (events.length === 0) return <p>Nothing was changed yet.</p>;
  return (
    <ul className="divide-y">
      {events.map((event) => {
        const change = changeOf(event);
        return (
          <li className="space-y-1 py-4" key={event.id}>
            <p className="font-medium">
              {EVENT_WORDS[event.action]}, {when(event.recorded_at)}
              {by(event.recorded_by_name)}
            </p>
            {change ? <p className="break-words">{change}</p> : null}
            {event.reason ? (
              <p className="break-words whitespace-pre-wrap">{event.reason}</p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
