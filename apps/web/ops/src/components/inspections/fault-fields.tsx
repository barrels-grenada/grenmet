"use client";

import type { Criterion, OpenFinding, Severity } from "@barrelsgd/api-client";
import { useState } from "react";
import { FIELD } from "@/components/controls";
import type { Shown } from "@/lib/inspections/answer";
import { isBelow } from "@/lib/inspections/answer";
import { SEVERITY_WORDS } from "@/lib/inspections/words";
import { when } from "@/lib/report-format";

/** What a fault still needs; the checklist and the inspection fill what they know. */
export function FaultFields({
  criterion,
  known,
  place,
  saved,
}: Readonly<{
  criterion: Criterion;
  /** Faults of this point that an earlier round reported. */
  known: OpenFinding[];
  /** Where the whole inspection is. */
  place: string | null;
  saved: Shown | undefined;
}>) {
  const own = criterion.severity ?? "medium";
  const [level, setLevel] = useState<Severity>(saved?.severity ?? own);
  const lower = criterion.severity ? isBelow(level, own) : false;
  return (
    <>
      {known.length > 0 ? (
        <label className="block">
          Is it a fault that was reported before?
          <select
            className={FIELD}
            defaultValue={saved?.known_finding_id ?? ""}
            name="known_finding_id"
          >
            <option value="">No, it is a new fault</option>
            {known.map((finding) => (
              <option key={finding.finding_id} value={finding.finding_id}>
                {finding.title}, {when(finding.raised_at)}
                {finding.work_order_number
                  ? `, work order ${finding.work_order_number}`
                  : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="block">
        How serious
        <select
          className={FIELD}
          name="severity"
          onChange={(event) => setLevel(event.target.value as Severity)}
          value={level}
        >
          {Object.entries(SEVERITY_WORDS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
              {value === criterion.severity ? " (from the checklist)" : ""}
            </option>
          ))}
        </select>
      </label>
      {lower ? (
        <label className="block">
          Why is it lower than the checklist says?
          <input
            className={FIELD}
            defaultValue={saved?.severity_reason ?? ""}
            maxLength={2000}
            name="severity_reason"
            required
          />
        </label>
      ) : null}
      <label className="block">
        Where (optional)
        <input
          className={FIELD}
          defaultValue={saved?.location ?? place ?? ""}
          maxLength={200}
          name="location"
        />
        {place && !saved?.location ? (
          <span className="text-muted-foreground">
            Filled in from this inspection. Make it more exact if you can.
          </span>
        ) : null}
      </label>
      <label className="block">
        What you did at once (optional)
        <textarea
          className={FIELD}
          defaultValue={saved?.immediate_action ?? ""}
          maxLength={4000}
          name="immediate_action"
          rows={2}
        />
      </label>
      {level === "critical" ? (
        <p>A critical fault is reported as soon as you save it.</p>
      ) : (
        <label className="flex min-h-12 items-center gap-3">
          <input
            className="size-5"
            defaultChecked={saved?.raise_now}
            name="raise_now"
            type="checkbox"
          />
          Report it now, not at the end of the inspection
        </label>
      )}
    </>
  );
}
