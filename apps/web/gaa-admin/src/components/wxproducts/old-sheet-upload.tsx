"use client";

import type { SheetReport } from "@barrelsgd/api-client";
import {
  eregisterCheckOldSheet,
  eregisterLoadOldSheet,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useRef, useState } from "react";
import { useAccountClient } from "@/lib/page-account-client";
import { FIELD_LABELS } from "./eregister-layout";
import { hoursText, localText, refusalText, sheetCounts } from "./old-hours";

/** Check a month of the hourly sheet, then send its good hours for approval. */
export function OldSheetUpload() {
  const client = useAccountClient();
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<SheetReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "load" | null>(null);
  // An answer about a file that is no longer the chosen one is dropped.
  const choice = useRef(0);

  function choose(next: File | null) {
    choice.current += 1;
    setFile(next);
    setReport(null);
    setError(null);
  }

  async function send(action: "check" | "load") {
    if (!file || busy) return;
    const asked = choice.current;
    setBusy(action);
    setError(null);
    let failed: string | null = null;
    let found: SheetReport | null = null;
    try {
      const call =
        action === "check" ? eregisterCheckOldSheet : eregisterLoadOldSheet;
      const answer = await call({
        body: { file },
        client,
        throwOnError: false,
      });
      found = answer.data ?? null;
      if (!found) {
        failed = refusalText(
          answer.error,
          answer.response?.status,
          "The file could not be checked. Try again."
        );
      }
    } catch {
      failed =
        action === "load"
          ? "No answer came, so it is not certain that the hours were saved. Check the file again: hours that wait already are shown."
          : "The file could not be read or sent. If you changed it after choosing it, choose it again.";
    }
    setBusy(null);
    if (asked !== choice.current) return;
    if (found) setReport(found);
    else setReport(null);
    setError(failed);
  }

  return (
    <section aria-label="Upload a sheet" className="flex flex-col gap-4">
      <form
        className="flex flex-col items-start gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void send("check");
        }}
      >
        <div className="w-full max-w-md space-y-1">
          <Label htmlFor="old-sheet">Hourly sheet of one month</Label>
          <Input
            accept=".xlsx,.csv"
            disabled={busy !== null}
            id="old-sheet"
            onChange={(event) => choose(event.target.files?.[0] ?? null)}
            type="file"
          />
        </div>
        <p className="text-muted-foreground max-w-prose text-sm">
          The Excel file (.xlsx) or a CSV of it, with the 37 columns of the
          hourly sheet and its times in Grenada time. Checking saves nothing.
        </p>
        <Button disabled={!file || busy !== null} type="submit">
          {busy === "check" ? "Checking…" : "Check the file"}
        </Button>
      </form>
      {error ? (
        <p className="text-destructive max-w-prose text-sm" role="alert">
          {error}
        </p>
      ) : null}
      {report ? (
        <SheetResult
          busy={busy !== null}
          onLoad={() => void send("load")}
          report={report}
        />
      ) : null}
    </section>
  );
}

function SheetResult({
  busy,
  onLoad,
  report,
}: {
  busy: boolean;
  onLoad: () => void;
  report: SheetReport;
}) {
  const counts = sheetCounts(report);
  const lines = [
    [counts.problems, "With a problem, not saved"],
    [counts.inRegister, "In the register already, left as they are"],
    [counts.waiting, "Waiting for approval already, left as they are"],
    [counts.notObserved, "Not observed (no pressure and no dry bulb)"],
    [counts.withoutRow, "Of the month, without a row in the file"],
  ] as const;
  const problems = report.hours.filter((hour) =>
    ["problem", "unreadable"].includes(hour.status)
  );
  const notes = report.hours.filter(
    (hour) =>
      (hour.status === "ready" || hour.status === "not_observed") &&
      hour.issues.some((issue) => issue.code !== "not_in_source")
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="space-y-2 rounded-lg border p-4 text-sm" role="status">
        <p className="font-semibold">
          {report.saved
            ? `${hoursText(counts.ready)} of ${report.month ?? "the file"} saved. Another person has to approve them.`
            : `${hoursText(counts.ready)} of ${report.month ?? "the file"} can be saved.`}
        </p>
        <ul className="list-disc pl-5">
          {lines
            .filter(([count]) => count > 0)
            .map(([count, text]) => (
              <li key={text}>
                {text}: {hoursText(count)}
              </li>
            ))}
        </ul>
      </div>
      {!report.saved && counts.ready > 0 ? (
        <Button className="self-start" disabled={busy} onClick={onLoad}>
          {busy ? "Saving…" : `Send ${hoursText(counts.ready)} for approval`}
        </Button>
      ) : null}
      <SheetIssues hours={problems} title="Rows with a problem" />
      <SheetIssues hours={notes} title="Rows to look at" />
      {report.gaps.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            Hours without a row ({counts.withoutRow})
          </summary>
          <p className="text-muted-foreground mt-2">
            A mistyped day leaves a gap here and puts its row at another hour.
          </p>
          <ul className="mt-2 list-disc pl-5 tabular-nums">
            {report.gaps.map((gap) => (
              <li key={gap.first}>
                {localText(gap.first)}
                {gap.hours > 1
                  ? ` to ${localText(gap.last)} (${hoursText(gap.hours)})`
                  : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function SheetIssues({
  hours,
  title,
}: {
  hours: SheetReport["hours"];
  title: string;
}) {
  if (hours.length === 0) return null;
  return (
    <details className="text-sm" open={hours.length <= 30}>
      <summary className="cursor-pointer font-medium">
        {title} ({hours.length})
      </summary>
      <ul className="mt-2 space-y-2">
        {hours.map((hour) => (
          <li key={hour.row}>
            <p className="font-medium tabular-nums">
              Row {hour.row}
              {hour.observed_at
                ? `, ${localText(hour.observed_at)} Grenada time`
                : ""}
            </p>
            <ul className="list-disc pl-5">
              {hour.issues
                .filter((issue) => issue.code !== "not_in_source")
                .map((issue) => (
                  <li key={`${issue.field}-${issue.code}-${issue.message}`}>
                    {FIELD_LABELS[issue.field]
                      ? `${FIELD_LABELS[issue.field]}: `
                      : ""}
                    {issue.message}
                  </li>
                ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}
