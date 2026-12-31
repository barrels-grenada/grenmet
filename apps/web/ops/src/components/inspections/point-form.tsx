"use client";

import type {
  AnswerPublic,
  Criterion,
  OpenFinding,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { useId, useRef, useState } from "react";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { FaultFields } from "@/components/inspections/fault-fields";
import { Answered, Undecided } from "@/components/inspections/record";
import { KeptForm } from "@/components/kept-form";
import { PhotoField } from "@/components/photo-field";
import { holdUnsaved } from "@/components/use-unsent-photo";
import { useWriter } from "@/components/writer";
import type { Again } from "@/lib/actions";
import type { Shown, Standing, Viewer } from "@/lib/inspections/answer";
import {
  answerOf,
  answerSchema,
  answerShown,
  CHOICE,
  decidedKeys,
  fails,
  isAsked,
  mayDecide,
  VALUE,
} from "@/lib/inspections/answer";
import { WHO_DECIDES } from "@/lib/inspections/words";
import { useSameSend } from "@/lib/same-send";

const NO_FAULTS: AnswerPublic[] = [];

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
        {criterion.unit ? (
          <span className="max-w-1/2 shrink-0">{criterion.unit}</span>
        ) : null}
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
  disabled,
  drafting,
}: Readonly<{
  choose: (event: React.MouseEvent, answer: string) => void;
  chosen: string | null;
  criterion: Criterion;
  /** While a photo is on its way: an answer now would leave it behind. */
  disabled: boolean;
  drafting: boolean;
}>) {
  // Enter in a field presses the first submit button: while more is asked for,
  // that must be "Save" and never another answer.
  const type = drafting ? "button" : "submit";
  const measured = criterion.kind === "number" || criterion.kind === "text";
  return (
    <fieldset
      className="flex flex-wrap gap-2 disabled:opacity-60"
      disabled={disabled}
    >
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
  disabled,
  onCancel,
  waiting,
  words,
}: Readonly<{
  answer: string;
  disabled: boolean;
  onCancel: () => void;
  /** Something is on its way: even giving up has to wait. */
  waiting: boolean;
  words: string;
}>) {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        className={`${BUTTON} disabled:opacity-60`}
        disabled={disabled}
        name="answer"
        type="submit"
        value={answer}
      >
        {words}
      </button>
      <button
        className={`${LINK} disabled:opacity-60`}
        disabled={waiting}
        onClick={(event) => {
          // Before the button is taken away: with it goes its own reset, and
          // the form would stay on the list of what is not saved.
          event.currentTarget.form?.reset();
          onCancel();
        }}
        type="button"
      >
        Cancel
      </button>
    </div>
  );
}

function PhotoFirst({ waits }: Readonly<{ waits: boolean }>) {
  return waits ? (
    <p>
      A photo did not go out. Send it again or leave it out before you save.
    </p>
  ) : null;
}

/** The saved photos this person may send again with a new answer. */
const photosOf = (own: boolean, saved: Shown | undefined) =>
  own ? (saved?.photo_ids ?? []) : [];

/** What was saved without the words of somebody else: they would go under a new name. */
const wordsOf = (own: boolean, saved: Shown | undefined) =>
  own || !saved
    ? saved
    : {
        ...saved,
        immediate_action: null,
        note: null,
        severity_reason: null,
        text: null,
      };

/** The number or the words that were saved, as the field shows them. */
function savedValue(saved: Shown | undefined) {
  return String(saved?.number ?? saved?.text ?? "");
}

/** "0.60" is the 0.6 that was saved. */
function sameValue(criterion: Criterion, value: string, saved: Shown) {
  return criterion.kind === "number"
    ? Number(value) === saved.number
    : value === savedValue(saved);
}

const UNJUDGED = new Set(["not_applicable", "not_checked"]);

/** Why the note is asked for, or null when it is free. */
function noteNeeded(criterion: Criterion, answer: string, fault: boolean) {
  if (UNJUDGED.has(answer)) return "Why";
  return isAsked(criterion.require_note, fault) ? "Note" : null;
}

function photoNeeded(criterion: Criterion, answer: string, fault: boolean) {
  return !UNJUDGED.has(answer) && isAsked(criterion.require_photo, fault);
}

/** Closed until it is needed, and always there for a browser without scripts. */
function NoteAndPhotos({
  asked,
  children,
  drafting,
  filled,
  isOpen,
  note,
  onNote,
  onToggle,
}: Readonly<{
  /** What the note must say, or null when it is free; and whether a photo lacks. */
  asked: { note: string | null; photo: boolean };
  children: ReactNode;
  drafting: boolean;
  filled: boolean;
  /** Opened by the person: what happens to the answer must not fold it. */
  isOpen: boolean;
  note: string;
  onNote: (note: string) => void;
  onToggle: (isOpen: boolean) => void;
}>) {
  return (
    <details
      onToggle={(event) => onToggle(event.currentTarget.open)}
      open={drafting || isOpen}
    >
      <summary className="inline-flex min-h-12 cursor-pointer items-center underline underline-offset-2">
        {filled && !drafting ? "Change the note or photos" : "Note and photos"}
      </summary>
      <div className="space-y-3">
        <label className="block">
          {asked.note ?? "Note (optional)"}
          <textarea
            className={FIELD}
            maxLength={4000}
            name="note"
            onChange={(event) => onNote(event.target.value)}
            required={asked.note !== null}
            rows={2}
            value={note}
          />
        </label>
        {asked.photo ? (
          <p>The checklist asks for a photo before you can finish.</p>
        ) : null}
        {children}
      </div>
    </details>
  );
}

/** What a fault needs, for a browser without scripts: it cannot be asked later. */
function PlainFault({
  criterion,
  known,
  place,
  saved,
}: Readonly<{
  criterion: Criterion;
  known: OpenFinding[];
  place: string | null;
  saved: Shown | undefined;
}>) {
  return criterion.kind === "text" ? null : (
    <noscript>
      <details>
        <summary>For a fault: how serious, and where</summary>
        <FaultFields
          criterion={criterion}
          known={known}
          place={place}
          plain
          saved={saved}
        />
      </details>
    </noscript>
  );
}

/**
 * What a fault needs. It stays while the answer changes, closed and not sent when
 * that is no fault: a number passes "7" on its way from "75" to "57".
 */
function FaultPart({
  drafting,
  fault,
  ...fields
}: Readonly<{
  criterion: Criterion;
  drafting: boolean;
  fault: boolean;
  known: OpenFinding[];
  place: string | null;
  saved: Shown | undefined;
}>) {
  const { criterion } = fields;
  return (
    <>
      {drafting && criterion.kind !== "text" ? (
        <fieldset
          className={fault ? "min-w-0 space-y-3" : "hidden"}
          disabled={!fault}
          hidden={!fault}
        >
          <legend className="sr-only">The fault: {criterion.label}</legend>
          <FaultFields {...fields} />
        </fieldset>
      ) : null}
      <PlainFault {...fields} />
    </>
  );
}

function OthersWords({ shown }: Readonly<{ shown: boolean }>) {
  return shown ? (
    <p className="text-muted-foreground">
      Somebody else gave the answer above. Their words and photos stay with it;
      yours go with the new one.
    </p>
  ) : null;
}

const isClosed = (saved: Standing | undefined, viewer: Viewer) =>
  saved?.result === "fail" && !mayDecide(saved, viewer);

/** The form, or who may answer instead. What was typed before that stays. */
function Answerable({
  children,
  closed,
  drafting,
}: Readonly<{ children: ReactNode; closed: boolean; drafting: boolean }>) {
  return (
    <>
      {closed ? <p>{WHO_DECIDES}</p> : null}
      {closed && !drafting ? null : children}
    </>
  );
}

/**
 * One point of the checklist. An answer that needs no more words is saved by one
 * press; the others open what they need first. Nothing is chosen beforehand.
 */
export function PointForm({
  action,
  criterion,
  faults = NO_FAULTS,
  known,
  onStands,
  once,
  own,
  photos: photosAt,
  place,
  saved,
  skew,
  withheld = false,
}: Readonly<{
  action: string;
  criterion: Criterion;
  /** The faults behind the saved answer that nobody decided about. */
  faults?: AnswerPublic[];
  known: OpenFinding[];
  /**
   * Called with the answer that counts now, the saved one or somebody else's, and
   * the faults behind it.
   */
  onStands: (answer: Standing, faults: AnswerPublic[]) => void;
  once: string;
  /**
   * Whether this person gave the saved answer: FastAPI takes a photo only from
   * who sent it, so the photos of somebody else stay with their answer.
   */
  own: boolean;
  /** `/api/photos/<org>`. */
  photos: string;
  place: string | null;
  saved: Standing | undefined;
  /** What the device's clock is behind the server, in milliseconds. */
  skew: () => number;
  /** What others reported is hidden from this person: only "Fault" is shown. */
  withheld?: boolean;
}>) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [value, setValue] = useState(savedValue(wordsOf(own, saved)));
  const [note, setNote] = useState(wordsOf(own, saved)?.note ?? "");
  const [photos, setPhotos] = useState(photosOf(own, saved));
  const [sending, setSending] = useState(false);
  /** A photo did not go out: saving now would leave it behind. */
  const [unsent, setUnsent] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  /** Counts up to empty the photo field. */
  const [emptied, setEmptied] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const me = useWriter();
  const viewer = { id: me, withheld };
  const decided = decidedKeys(faults, viewer);
  /** The answer that counts is a fault this person cannot decide about. */
  const closed = isClosed(saved, viewer);
  const locked = sending || unsent || closed;
  const earlier = wordsOf(own, saved);
  const send = useSameSend(() => Date.now() + skew());
  const measured = criterion.kind === "number" || criterion.kind === "text";
  const fault = draft !== null && fails(criterion, { answer: draft, value });
  const drafting = draft !== null;
  const needed = noteNeeded(criterion, draft ?? "", fault);
  const photo = photoNeeded(criterion, draft ?? "", fault);

  function choose(event: React.MouseEvent, answer: string) {
    const failing = fails(criterion, { answer, value });
    // Words and photos of one answer must not slip along with another.
    const changed =
      saved !== undefined &&
      (answer !== answerOf(saved) ||
        (measured && !sameValue(criterion, value, saved))) &&
      (note !== "" || photos.length > 0);
    const more =
      changed ||
      failing ||
      noteNeeded(criterion, answer, failing) !== null ||
      photoNeeded(criterion, answer, failing);
    if (more || draft !== null) {
      event.preventDefault();
      setDraft(answer);
      // Nothing is typed yet, but leaving now would keep the old answer.
      if (event.currentTarget instanceof HTMLButtonElement) {
        const { form } = event.currentTarget;
        if (form) holdUnsaved(form);
      }
    }
  }

  /** Under a saved answer a new note or photo needs its own way to be saved. */
  function addTo() {
    const form = field.current?.form;
    if (!form) return;
    // Taking a photo off is no typing, so the form does not notice it itself.
    holdUnsaved(form);
    if (!saved) return;
    // From the form: a photo can arrive after more was typed than this render knows.
    const typed = String(new FormData(form).get("value") ?? "");
    const other = typed.trim() !== "" && !sameValue(criterion, typed, saved);
    setDraft((now) => now ?? (other ? VALUE : answerOf(saved)));
  }

  /** What is typed last counts, also after "Not checked". */
  function type(typed: string) {
    setValue(typed);
    if (typed.trim()) setDraft((now) => now && VALUE);
  }

  /** Back to what is saved: nothing of the answer that was given up stays. */
  function cancel() {
    setDraft(null);
    setValue(savedValue(earlier));
    setNote(earlier?.note ?? "");
    setPhotos(photosOf(own, saved));
    setUnsent(false);
    setNotesOpen(false);
    setEmptied((times) => times + 1);
  }

  const stay = {
    prepare(data: FormData) {
      const { at, id: key } = send.for(JSON.stringify([...data]));
      data.set("at", at);
      data.set("request", key);
    },
    saved(data: FormData) {
      send.wentIn();
      setDraft(null);
      setNotesOpen(false);
      const form = answerSchema.safeParse(Object.fromEntries(data));
      if (form.success) {
        const shown = answerShown(criterion, form.data);
        // A reading that was given up must not come back with the next note.
        setValue((now) =>
          now === (data.get("value") ?? "") ? savedValue(shown) : now
        );
        const mine = { answered_by: me, client_key: form.data.request };
        const named = form.data.seen_faults ?? [];
        onStands(
          { ...shown, ...mine },
          faults.filter((fault) => !named.includes(fault.client_key))
        );
      }
      return "Saved.";
    },
    /** What was typed stays, under the answer it would replace. */
    overtaken(
      { answer, faults: behind }: Again,
      data: FormData,
      form: HTMLFormElement
    ) {
      if (!answer) return;
      onStands(answer, behind ?? []);
      setDraft((now) => now ?? String(data.get("answer")));
      holdUnsaved(form);
    },
  };

  return (
    <div className="space-y-3">
      {saved ? (
        <Answered answer={saved} criterion={criterion} photos={photosAt} />
      ) : null}
      <Undecided
        criterion={criterion}
        faults={faults}
        photos={photosAt}
        viewer={viewer}
      />
      <Answerable closed={closed} drafting={drafting}>
        <KeptForm action={action} className="space-y-3" once={once} stay={stay}>
          <input
            name="criterion"
            ref={field}
            type="hidden"
            value={criterion.key}
          />
          <input name="seen" type="hidden" value={saved?.client_key ?? ""} />
          <input
            name="seen_faults"
            type="hidden"
            value={JSON.stringify(decided)}
          />
          {measured ? (
            <ValueField
              criterion={criterion}
              id={id}
              onChange={type}
              value={value}
            />
          ) : null}
          <AnswerButtons
            choose={choose}
            chosen={draft ?? (saved ? answerOf(saved) : null)}
            criterion={criterion}
            disabled={locked}
            drafting={drafting}
          />
          <FaultPart
            criterion={criterion}
            drafting={drafting}
            fault={fault}
            known={known}
            place={place}
            saved={earlier?.result === "fail" ? earlier : undefined}
          />
          <NoteAndPhotos
            asked={{ note: needed, photo: photo && photos.length === 0 }}
            drafting={drafting || unsent}
            filled={Boolean(note) || photos.length > 0}
            isOpen={notesOpen}
            note={note}
            onNote={(typed) => {
              setNote(typed);
              addTo();
            }}
            onToggle={setNotesOpen}
          >
            <OthersWords shown={drafting && saved !== undefined && !own} />
            <PhotoField
              about={criterion.label}
              address={photosAt}
              busy={sending}
              ids={photos}
              key={emptied}
              onBusy={(busy) => {
                // Also when it was opened before the scripts ran.
                if (busy) setNotesOpen(true);
                setSending(busy);
              }}
              onChange={(ids) => {
                setPhotos(ids);
                addTo();
              }}
              onUnsent={setUnsent}
              product="inspections"
            />
          </NoteAndPhotos>
          <PhotoFirst waits={unsent && !sending} />
          {draft === null ? null : (
            <SaveRow
              answer={draft}
              disabled={locked}
              onCancel={cancel}
              waiting={sending}
              words={fault ? "Save the fault" : "Save"}
            />
          )}
        </KeptForm>
      </Answerable>
    </div>
  );
}
