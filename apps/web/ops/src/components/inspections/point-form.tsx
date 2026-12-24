"use client";

import type { Criterion, OpenFinding } from "@barrelsgd/api-client";
import { useId, useRef, useState } from "react";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { FaultFields } from "@/components/inspections/fault-fields";
import { Answered } from "@/components/inspections/record";
import { KeptForm } from "@/components/kept-form";
import type { Shown } from "@/lib/inspections/answer";
import {
  answerOf,
  answerSchema,
  answerShown,
  CHOICE,
  fails,
  VALUE,
} from "@/lib/inspections/answer";

interface Option {
  answer: string;
  words: string;
}

/** The answers this point can take, the plain one first. */
function optionsOf(criterion: Criterion): Option[] {
  const plain: Option[] =
    criterion.kind === "pass_fail"
      ? [
          { answer: "pass", words: "In order" },
          { answer: "fail", words: "Fault" },
        ]
      : (criterion.choices ?? []).map(({ value }) => ({
          answer: `${CHOICE}${value}`,
          words: value,
        }));
  return [
    ...plain,
    { answer: "not_checked", words: "Not checked" },
    ...(criterion.allow_not_applicable
      ? [{ answer: "not_applicable", words: "Does not apply here" }]
      : []),
  ];
}

function range({ max_value: max, min_value: min, unit }: Criterion) {
  const of = unit ? ` ${unit}` : "";
  if (min != null && max != null) return `In order from ${min} to ${max}${of}`;
  if (min != null) return `In order from ${min}${of} up`;
  return max == null ? null : `In order up to ${max}${of}`;
}

function ValueField({
  criterion,
  id,
  onChange,
  value,
}: Readonly<{
  criterion: Criterion;
  id: string;
  onChange: (value: string) => void;
  value: string;
}>) {
  const shared = {
    "aria-label": criterion.label,
    className: FIELD,
    name: "value",
    value,
  };
  if (criterion.kind === "text") {
    return (
      <textarea
        {...shared}
        maxLength={4000}
        onChange={(event) => onChange(event.target.value)}
        rows={2}
      />
    );
  }
  const hint = range(criterion);
  return (
    <div>
      <div className="flex items-center gap-2">
        <input
          {...shared}
          aria-describedby={hint ? `${id}-range` : undefined}
          onChange={(event) => onChange(event.target.value)}
          step="any"
          type="number"
        />
        {criterion.unit}
      </div>
      {hint ? (
        <p className="text-muted-foreground" id={`${id}-range`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function AnswerButtons({
  choose,
  chosen,
  criterion,
  drafting,
}: Readonly<{
  choose: (event: React.MouseEvent, answer: string) => void;
  chosen: string | null;
  criterion: Criterion;
  drafting: boolean;
}>) {
  // Enter in a field presses the first submit button: while more is asked for,
  // that must be "Save" and never another answer.
  const type = drafting ? "button" : "submit";
  const measured = criterion.kind === "number" || criterion.kind === "text";
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="sr-only">Answer: {criterion.label}</legend>
      {measured ? (
        <button
          className={drafting ? LINK : BUTTON}
          name="answer"
          onClick={(event) => choose(event, VALUE)}
          type={type}
          value={VALUE}
        >
          {drafting ? "Use the answer above" : "Save"}
        </button>
      ) : null}
      {optionsOf(criterion).map(({ answer, words }) => (
        <button
          aria-pressed={chosen === answer}
          className={`${LINK} aria-pressed:border-primary aria-pressed:border-2 aria-pressed:font-semibold`}
          key={answer}
          name="answer"
          onClick={(event) => choose(event, answer)}
          type={type}
          value={answer}
        >
          {words}
        </button>
      ))}
    </fieldset>
  );
}

function SaveRow({
  answer,
  onCancel,
  words,
}: Readonly<{ answer: string; onCancel: () => void; words: string }>) {
  return (
    <div className="flex flex-wrap gap-2">
      <button className={BUTTON} name="answer" type="submit" value={answer}>
        {words}
      </button>
      <button className={LINK} onClick={onCancel} type="button">
        Cancel
      </button>
    </div>
  );
}

const UNJUDGED = new Set(["not_applicable", "not_checked"]);

/** Why the note is asked for, or null when it is free. */
function noteNeeded(criterion: Criterion, answer: string, fault: boolean) {
  if (UNJUDGED.has(answer)) return "Why";
  const { require_note: when } = criterion;
  return when === "always" || (when === "on_fail" && fault) ? "Note" : null;
}

/**
 * One point of the checklist. An answer that needs no more words is saved by one
 * press; the others open what they need first. Nothing is chosen beforehand.
 */
export function PointForm({
  action,
  criterion,
  known,
  onSaved,
  once,
  place,
  saved,
  skew,
}: Readonly<{
  action: string;
  criterion: Criterion;
  known: OpenFinding[];
  onSaved: (shown: Shown) => void;
  once: string;
  place: string | null;
  saved: Shown | undefined;
  /** What the device's clock is behind the server, in milliseconds. */
  skew: () => number;
}>) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [value, setValue] = useState(
    String(saved?.number ?? saved?.text ?? "")
  );
  const [note, setNote] = useState(saved?.note ?? "");
  /** The last send: the same answer again must carry the same key and time. */
  const last = useRef<{ at: string; key: string; sent: string }>(null);
  const measured = criterion.kind === "number" || criterion.kind === "text";
  const fault = draft !== null && fails(criterion, { answer: draft, value });
  const needed = noteNeeded(criterion, draft ?? "", fault);

  function choose(event: React.MouseEvent, answer: string) {
    const failing = fails(criterion, { answer, value });
    const more = failing || noteNeeded(criterion, answer, failing) !== null;
    if (more || draft !== null) {
      event.preventDefault();
      setDraft(answer);
    }
  }

  const stay = {
    prepare(data: FormData) {
      const sent = JSON.stringify([...data]);
      if (last.current?.sent !== sent) {
        const at = new Date(Date.now() + skew()).toISOString();
        last.current = { at, key: crypto.randomUUID(), sent };
      }
      data.set("at", last.current.at);
      data.set("request", last.current.key);
    },
    saved(data: FormData) {
      last.current = null;
      setDraft(null);
      const form = answerSchema.safeParse(Object.fromEntries(data));
      if (form.success) onSaved(answerShown(criterion, form.data));
      return "Saved.";
    },
  };

  return (
    <div className="space-y-3">
      {saved ? <Answered answer={saved} criterion={criterion} /> : null}
      <KeptForm action={action} className="space-y-3" once={once} stay={stay}>
        <input name="criterion" type="hidden" value={criterion.key} />
        {measured ? (
          <ValueField
            criterion={criterion}
            id={id}
            onChange={setValue}
            value={value}
          />
        ) : null}
        <AnswerButtons
          choose={choose}
          chosen={draft ?? (saved ? answerOf(saved) : null)}
          criterion={criterion}
          drafting={draft !== null}
        />
        {fault ? (
          <FaultFields
            criterion={criterion}
            known={known}
            place={place}
            saved={saved?.result === "fail" ? saved : undefined}
          />
        ) : null}
        <details open={draft !== null || undefined}>
          <summary className="inline-flex min-h-12 cursor-pointer items-center underline underline-offset-2">
            {note && draft === null ? "Change the note" : "Note"}
          </summary>
          <label className="block">
            {needed ?? "Note (optional)"}
            <textarea
              className={FIELD}
              maxLength={4000}
              name="note"
              onChange={(event) => setNote(event.target.value)}
              required={needed !== null}
              rows={2}
              value={note}
            />
          </label>
        </details>
        {draft === null ? null : (
          <SaveRow
            answer={draft}
            onCancel={() => setDraft(null)}
            words={fault ? "Save the fault" : "Save"}
          />
        )}
      </KeptForm>
    </div>
  );
}
