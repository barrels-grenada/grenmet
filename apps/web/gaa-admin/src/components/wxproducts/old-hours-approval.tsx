"use client";

import type { OldHour } from "@barrelsgd/api-client";
import {
  eregisterApproveOldHours,
  eregisterRefuseOldHour,
  eregisterTakeBackOldHour,
  useEregisterListOldHours,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useState } from "react";
import { useAccountClient } from "@/lib/page-account-client";
import { useEregisterCan } from "./eregister-access";
import {
  calculatedText,
  cellOf,
  changeLines,
  filledColumns,
  hoursText,
  localText,
  originText,
  refusalText,
  utcText,
} from "./old-hours";

const MIN_REASON = 3;

/** The days that wait, and the hours of one day beside the paper, to approve. */
export function OldHoursApproval() {
  const client = useAccountClient();
  const can = useEregisterCan();
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failures, setFailures] = useState<string[]>([]);
  const [refusing, setRefusing] = useState<OldHour | null>(null);
  const list = useEregisterListOldHours(
    { query: chosen ? { day: chosen } : undefined },
    {
      // A copy kept from before an entry or an upload would say that nothing waits.
      query: { refetchOnWindowFocus: false, staleTime: 0 },
    }
  );
  const days = list.data?.days ?? [];
  const hours = chosen ? (list.data?.hours ?? []) : [];
  const others = hours.filter((hour) => !hour.own);

  async function approve() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setFailures([]);
    try {
      const { data, error, response } = await eregisterApproveOldHours({
        body: { ids: others.map((hour) => hour.id) },
        client,
        throwOnError: false,
      });
      if (data) {
        if (data.approved > 0) {
          setMessage(
            `${hoursText(data.approved)} approved and kept as archive records.`
          );
        }
        setFailures(
          data.not_approved.map(
            (item) =>
              `${item.observed_at ? `${utcText(item.observed_at)}: ` : ""}${item.reason}`
          )
        );
      } else {
        setFailures([
          refusalText(
            error,
            response?.status,
            "Nothing was approved. Try again."
          ),
        ]);
      }
    } catch {
      setFailures([
        "No answer came. The list below shows which hours still wait.",
      ]);
    }
    await list.refetch();
    setBusy(false);
  }

  if (list.isPending && !chosen) return <p role="status">Loading…</p>;
  return (
    <section aria-label="Approve old hours" className="flex flex-col gap-4">
      {message ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="status">
          {message}
        </p>
      ) : null}
      {failures.length > 0 ? (
        <ul className="text-destructive list-disc pl-5 text-sm" role="alert">
          {failures.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : null}
      {list.isError ? (
        <p className="text-destructive text-sm" role="alert">
          The waiting hours could not be loaded. Reload the page to try again.
        </p>
      ) : null}
      {list.data && days.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No old hours are waiting for approval.
        </p>
      ) : null}
      {days.length > 0 ? (
        <nav aria-label="Days that wait" className="flex flex-wrap gap-2">
          {days.map((day) => (
            <Button
              aria-current={day.day === chosen ? "true" : undefined}
              disabled={busy}
              key={day.day}
              onClick={() => {
                setMessage(null);
                setFailures([]);
                setChosen(day.day);
              }}
              size="sm"
              variant={day.day === chosen ? "default" : "outline"}
            >
              {day.day} ({day.waiting})
            </Button>
          ))}
        </nav>
      ) : null}
      {chosen && list.isPending ? <p role="status">Loading…</p> : null}
      {hours.length > 0 ? (
        <>
          <p className="max-w-prose text-sm">
            These are the values that will be kept. Compare each one with the
            paper register before you approve. The register works out the ones
            marked &ldquo;calculated&rdquo; itself, as it does for every entry.
            Refuse an hour that is wrong, so it can be entered again.
          </p>
          <Corrections hours={hours} />
          <HoursTable busy={busy} hours={hours} onRefuse={setRefusing} />
          <Warnings hours={hours} />
          {can("eregister.observations.accept") ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={busy || others.length === 0} onClick={approve}>
                {busy ? "Approving…" : `Approve ${hoursText(others.length)}`}
              </Button>
              {others.length < hours.length ? (
                <p className="text-muted-foreground text-sm">
                  You entered {hoursText(hours.length - others.length)} of this
                  day yourself: another person approves those.
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      {refusing ? (
        <RefuseDialog
          hour={refusing}
          onClose={() => setRefusing(null)}
          onRefused={(text) => {
            setRefusing(null);
            setFailures([]);
            setMessage(text);
            void list.refetch();
          }}
        />
      ) : null}
    </section>
  );
}

function HoursTable({
  busy,
  hours,
  onRefuse,
}: {
  busy: boolean;
  hours: OldHour[];
  onRefuse: (hour: OldHour) => void;
}) {
  const can = useEregisterCan();
  const columns = filledColumns(hours);
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="text-xs tabular-nums">
        <caption className="sr-only">Old hours that wait for approval</caption>
        <thead>
          <tr className="border-b text-left align-bottom">
            <th className="bg-card sticky left-0 px-3 py-2" scope="col">
              Grenada time
            </th>
            <th className="px-2 py-2" scope="col">
              UTC
            </th>
            {columns.map((column) => (
              <th
                className="min-w-14 px-2 py-2 font-medium"
                key={column.keys.join("-")}
                scope="col"
              >
                {column.label}
                {column.code ? (
                  <span className="text-muted-foreground block font-normal">
                    {column.code}
                  </span>
                ) : null}
              </th>
            ))}
            <th className="min-w-64 px-2 py-2" scope="col">
              Warnings
            </th>
            <th className="min-w-40 px-2 py-2" scope="col">
              Entered
            </th>
            <th className="px-2 py-2" scope="col">
              <span className="sr-only">Refuse</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {hours.map((hour) => (
            <tr className="border-b align-top last:border-0" key={hour.id}>
              <th
                className="bg-card sticky left-0 px-3 py-2 text-left whitespace-nowrap"
                scope="row"
              >
                {localText(hour.observed_at).slice(11)}
              </th>
              <td className="px-2 py-2 whitespace-nowrap">
                {new Date(hour.observed_at)
                  .toISOString()
                  .slice(8, 16)
                  .replace("T", " ")}
              </td>
              {columns.map((column) => (
                <td
                  className="max-w-60 px-2 py-2 font-mono wrap-break-word"
                  key={column.keys.join("-")}
                >
                  {cellOf(hour, column)}
                  <Calculated text={calculatedText(hour, column)} />
                </td>
              ))}
              <td className="px-2 py-2">
                {hour.issues.map((issue) => (
                  <p key={`${issue.field}-${issue.code}-${issue.message}`}>
                    {issue.message}
                  </p>
                ))}
              </td>
              <td className="px-2 py-2">
                {hour.own ? "You" : (hour.entered_by_name ?? "Unknown")}
                <span className="text-muted-foreground block">
                  {originText(hour)}
                </span>
              </td>
              <td className="px-2 py-2">
                {hour.own || can("eregister.observations.reject") ? (
                  <Button
                    aria-label={`${hour.own ? "Take back" : "Refuse"} ${utcText(hour.observed_at)}`}
                    disabled={busy}
                    onClick={() => onRefuse(hour)}
                    size="sm"
                    variant="outline"
                  >
                    {hour.own ? "Take back" : "Refuse"}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What a correction changes: an emptied value has no column in the table. */
function Corrections({ hours }: { hours: OldHour[] }) {
  const corrections = hours.filter((hour) => hour.correction);
  if (corrections.length === 0) return null;
  return (
    <section
      aria-label="Corrections"
      className="max-w-prose space-y-3 rounded-lg border px-4 py-3 text-sm"
    >
      <p>
        <span className="font-medium">
          Corrections of hours that are kept already.
        </span>{" "}
        The kept hour stays public as it is until the correction is approved.
      </p>
      {corrections.map((hour) => (
        <div key={hour.id}>
          <p className="font-medium">
            {localText(hour.observed_at).slice(11)} Grenada time
          </p>
          <p className="wrap-break-word">Reason: {hour.correction?.reason}</p>
          <ul className="list-disc pl-5 wrap-break-word">
            {changeLines(hour).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** Beside the button too: the table's own column is far to the right. */
function Warnings({ hours }: { hours: OldHour[] }) {
  const lines = hours.flatMap((hour) =>
    hour.issues
      // What the sheet never has is the same on every hour.
      .filter((issue) => issue.code !== "not_in_source")
      .map(
        (issue) => `${localText(hour.observed_at).slice(11)}: ${issue.message}`
      )
  );
  if (lines.length === 0) return null;
  // One message can come from two fields of an hour.
  return (
    <section aria-label="Warnings" className="max-w-prose space-y-1 text-sm">
      <p className="font-medium">Check these before you approve</p>
      <ul className="list-disc pl-5">
        {[...new Set(lines)].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

function Calculated({ text }: { text: string | null }) {
  if (!text) return null;
  return <span className="text-muted-foreground block font-sans">{text}</span>;
}

function RefuseDialog({
  hour,
  onClose,
  onRefused,
}: {
  hour: OldHour;
  onClose: () => void;
  onRefused: (message: string) => void;
}) {
  const client = useAccountClient();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verb = hour.own ? "Take back" : "Refuse";

  async function submit() {
    setBusy(true);
    setError(null);
    const call = hour.own ? eregisterTakeBackOldHour : eregisterRefuseOldHour;
    try {
      const answer = await call({
        body: { reason },
        client,
        path: { old_hour_id: hour.id },
        throwOnError: false,
      });
      if (answer.response?.ok) {
        onRefused(
          `${utcText(hour.observed_at)} was removed from the list. It can be entered again.`
        );
        return;
      }
      setError(
        refusalText(
          answer.error,
          answer.response?.status,
          "Nothing was changed. Try again."
        )
      );
    } catch {
      setError("No answer came. Close this and look at the list again.");
    }
    setBusy(false);
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {verb} {utcText(hour.observed_at)}?
          </DialogTitle>
          <DialogDescription>
            The values are not used. The hour can then be entered again.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1.5 text-sm" htmlFor="old-hour-reason">
          <span className="font-medium">Reason (required)</span>
          <Textarea
            id="old-hour-reason"
            maxLength={1000}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            value={reason}
          />
        </label>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button
            disabled={busy || reason.trim().length < MIN_REASON}
            onClick={submit}
          >
            {busy ? "Saving…" : verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
