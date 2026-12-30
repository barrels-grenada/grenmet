"use client";

import { useState } from "react";
import { Panel } from "../_components/panel";
import type { HandoverFormProps } from "./handover-form";
import { HandoverForm } from "./handover-form";
import { heading, when } from "./handover-view";

export type HandoverOffer = Omit<HandoverFormProps, "onTyped">;

export interface OtherShift {
  start: string;
  title: string;
}

interface Offered {
  form: HandoverOffer;
  others: readonly OtherShift[];
}

/**
 * The other shifts that still have no handover, for a writer who means one.
 * Plain links: the browser then asks before it drops what was typed.
 */
function OtherShifts({ shifts }: { shifts: readonly OtherShift[] }) {
  if (shifts.length === 0) return null;
  return (
    <p className="text-muted-foreground mb-4 text-sm">
      Another shift?{" "}
      {shifts.map(({ start, title }) => (
        <a
          className="text-foreground mr-3 underline underline-offset-4"
          href={`/handover?shift=${encodeURIComponent(start)}`}
          key={start}
        >
          {title}, {when(start)}
        </a>
      ))}
    </p>
  );
}

/**
 * The form of the shift to hand over. Once something is typed it stays with its shift
 * until it is saved, also when the page is read again and would offer another shift:
 * after somebody signs or changes another record on it, or when the clock moves on.
 */
export function HandoverPanel({ offered }: { offered: Offered | null }) {
  const [typed, setTyped] = useState<Offered | null>(null);
  const shown = typed ?? offered;
  if (!shown) return null;
  const { form, others } = shown;
  return (
    <Panel
      description="For the person who is leaving. Filled in from the saved records; add what the next shift needs to know."
      title={`${form.correction ? "Correct" : "Hand over"}: ${heading(form.shift.title, form.shift.from, form.shift.to)}`}
    >
      {form.correction ? null : <OtherShifts shifts={others} />}
      <HandoverForm
        {...form}
        key={`${form.shift.from}-${form.correction}`}
        onTyped={(dirty) => setTyped(dirty ? shown : null)}
      />
    </Panel>
  );
}
