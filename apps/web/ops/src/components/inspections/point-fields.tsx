"use client";

import type { Criterion } from "@barrelsgd/api-client";
import { useEffect, useState } from "react";
import { FIELD, FIELDS } from "@/components/controls";
import {
  EVIDENCE_WORDS,
  faultOf,
  KIND_WORDS,
  SEVERITY_WORDS,
} from "@/lib/inspections/words";

function Tick({
  checked,
  name,
  words,
}: Readonly<{ checked: boolean; name: string; words: string }>) {
  return (
    <label className="flex min-h-12 items-center gap-3">
      <input
        className="size-5"
        defaultChecked={checked}
        name={name}
        type="checkbox"
      />
      {words}
    </label>
  );
}

function When({
  label,
  name,
  value,
}: Readonly<{ label: string; name: string; value: string }>) {
  return (
    <label className="block">
      {label}
      <select className={FIELD} defaultValue={value} name={name}>
        {Object.entries(EVIDENCE_WORDS).map(([key, words]) => (
          <option key={key} value={key}>
            {words}
          </option>
        ))}
      </select>
    </label>
  );
}

function NumberFields({ point }: Readonly<{ point: Criterion | undefined }>) {
  return (
    <fieldset className="space-y-4">
      <legend className="font-medium">For a number</legend>
      <p className="text-muted-foreground">
        A number outside these limits is a fault. Without limits it never is.
      </p>
      <div className={FIELDS}>
        {(["min_value", "max_value"] as const).map((name) => (
          <label className="block" key={name}>
            {name === "min_value" ? "Lowest" : "Highest"} number that is in
            order (optional)
            <input
              className={FIELD}
              defaultValue={point?.[name] ?? ""}
              name={name}
              step="any"
              type="number"
            />
          </label>
        ))}
        <label className="block">
          Unit (optional)
          <input
            className={FIELD}
            defaultValue={point?.unit ?? ""}
            maxLength={20}
            name="unit"
          />
        </label>
      </div>
    </fieldset>
  );
}

function ChoiceFields({ point }: Readonly<{ point: Criterion | undefined }>) {
  const choices = point?.choices ?? [];
  const lines = (fails: boolean) =>
    choices
      .filter((choice) => Boolean(choice.fails) === fails)
      .map((choice) => choice.value)
      .join("\n");
  return (
    <fieldset className="space-y-4">
      <legend className="font-medium">For your own answers</legend>
      <div className={FIELDS}>
        <label className="block">
          Answers that are in order, one on each line
          <textarea
            className={FIELD}
            defaultValue={lines(false)}
            name="choices_fine"
            rows={3}
          />
        </label>
        <label className="block">
          Answers that are a fault, one on each line (optional)
          <textarea
            className={FIELD}
            defaultValue={lines(true)}
            name="choices_fault"
            rows={2}
          />
        </label>
      </div>
    </fieldset>
  );
}

function FaultLevel({
  drafted,
  point,
}: Readonly<{ drafted: boolean; point: Criterion | undefined }>) {
  // A name that was made from the words of the point follows them.
  const named =
    point?.fault_label === faultOf(point?.label ?? "")
      ? null
      : point?.fault_label;
  return (
    <fieldset className="space-y-4">
      <legend className="font-medium">When it is a fault</legend>
      <div className={FIELDS}>
        <label className="block">
          How serious
          <select
            className={FIELD}
            defaultValue={point?.severity ?? ""}
            name="severity"
          >
            <option value="">Choose…</option>
            {Object.entries(SEVERITY_WORDS).map(([key, words]) => (
              <option key={key} value={key}>
                {words}
              </option>
            ))}
          </select>
          {drafted && point?.severity ? (
            <span className="block font-medium">
              This level may still be the suggestion of the ready draft. The
              airport decides it.
            </span>
          ) : null}
          <span className="text-muted-foreground">
            The inspector can raise it, and needs a reason to lower it. It can
            wait until the checklist is published.
          </span>
        </label>
        <label className="block">
          What the fault is called (optional)
          <input
            className={FIELD}
            defaultValue={named ?? ""}
            maxLength={200}
            name="fault_label"
          />
          <span className="text-muted-foreground">
            For example &ldquo;Runway light out&rdquo;. Left empty, it is
            &ldquo;Fault:&rdquo; and what is checked.
          </span>
        </label>
      </div>
    </fieldset>
  );
}

/**
 * What one point of a checklist asks. With scripts it shows what belongs to the
 * chosen kind; without them all of it, and the server reads what belongs.
 */
export function PointFields({
  drafted = false,
  parts,
  point,
  section,
}: Readonly<{
  /** From a ready draft that nobody approved yet: its levels are suggestions. */
  drafted?: boolean;
  parts: { key: string; title: string }[];
  /** None for a new point. */
  point?: Criterion;
  section?: string;
}>) {
  const [kind, setKind] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(null);
  // Null until the scripts run: only then can the page follow the choices.
  useEffect(() => {
    setKind(point?.kind ?? "");
    setPart(section ?? "");
  }, [point, section]);
  const shows = (one: Criterion["kind"]) => kind === null || kind === one;
  return (
    <>
      <label className="block">
        What is checked
        <input
          className={FIELD}
          defaultValue={point?.label}
          maxLength={200}
          name="label"
          required
        />
        <span className="text-muted-foreground">
          Say how it should be, for example &ldquo;Runway lights working and
          clean&rdquo;.
        </span>
      </label>
      <label className="block">
        How to check it (optional)
        <textarea
          className={FIELD}
          defaultValue={point?.guidance}
          maxLength={4000}
          name="guidance"
          rows={2}
        />
      </label>
      <div className={FIELDS}>
        <label className="block">
          Part of the checklist
          <select
            className={FIELD}
            defaultValue={section ?? ""}
            name="section"
            onChange={(event) => setPart(event.target.value)}
            required
          >
            {section ? null : <option value="">Choose…</option>}
            {parts.map(({ key, title }) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
            <option value="+new">A new part</option>
          </select>
        </label>
        {part === null || part === "+new" ? (
          <label className="block">
            Name of the new part{part === null ? " (only for a new part)" : ""}
            <input
              className={FIELD}
              maxLength={200}
              name="new_section"
              required={part === "+new"}
            />
          </label>
        ) : null}
        <label className="block">
          How it is answered
          <select
            className={FIELD}
            defaultValue={point?.kind ?? ""}
            name="kind"
            onChange={(event) => setKind(event.target.value)}
            required
          >
            {point ? null : <option value="">Choose…</option>}
            {Object.entries(KIND_WORDS).map(([key, words]) => (
              <option key={key} value={key}>
                {words}
              </option>
            ))}
          </select>
        </label>
      </div>
      {shows("number") ? <NumberFields point={point} /> : null}
      {shows("choice") ? <ChoiceFields point={point} /> : null}
      {kind === "text" ? null : <FaultLevel drafted={drafted} point={point} />}
      <div className={FIELDS}>
        <When
          label="A note"
          name="require_note"
          value={point?.require_note ?? "on_fail"}
        />
        <When
          label="A photo"
          name="require_photo"
          value={point?.require_photo ?? "never"}
        />
      </div>
      <Tick
        checked={point?.required !== false}
        name="required"
        words="A round cannot be finished without this point"
      />
      <Tick
        checked={point?.allow_not_applicable ?? false}
        name="allow_not_applicable"
        words="The inspector may say that it does not apply here"
      />
    </>
  );
}
