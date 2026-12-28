"use client";

import type { CarparkStaffView } from "@barrelsgd/api-client";
import { DraftNotice } from "@barrelsgd/pwa-kit/components/draft-notice";
import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useKeepDraft } from "@barrelsgd/pwa-kit/lib/draft";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { FIELD, PRIMARY_BUTTON } from "@/components/notice";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { CarParkDetails } from "@/lib/product-api";

const MAX_SPACES = 100_000;
const DIGITS = /^\d+$/u;

/** The number typed, null when left empty, or undefined when it is not a count. */
function spaces(text: string): number | null | undefined {
  const typed = text.trim();
  if (typed === "") {
    return null;
  }
  const value = DIGITS.test(typed) ? Number(typed) : 0;
  return value >= 1 && value <= MAX_SPACES ? value : undefined;
}

/** The form as typed. */
export interface CarParkDraft {
  readonly count: string;
  readonly inUse: boolean;
  readonly isPublic: boolean;
  readonly name: string;
  readonly place: string;
}

export function parseCarParkDraft(value: unknown): CarParkDraft | null {
  const row = value as Partial<CarParkDraft> | null;
  return typeof row?.count === "string" &&
    typeof row.name === "string" &&
    typeof row.place === "string" &&
    typeof row.inUse === "boolean" &&
    typeof row.isPublic === "boolean"
    ? (row as CarParkDraft)
    : null;
}

function savedOf(existing: CarparkStaffView | null): CarParkDraft {
  return {
    count: existing?.space_count?.toString() ?? "",
    inUse: existing?.in_use ?? true,
    isPublic: existing?.is_public ?? false,
    name: existing?.name ?? "",
    place: existing?.place ?? "",
  };
}

/** The form, opened with what was typed earlier. "Start again" opens it afresh. */
export function CarParkForm(props: FormProps) {
  const [round, setRound] = useState(0);
  return (
    <Fields
      {...props}
      key={round}
      onRestart={() => {
        props.draft.clear();
        setRound(round + 1);
      }}
    />
  );
}

interface FormProps {
  readonly draft: DraftSlot<CarParkDraft>;
  readonly existing: CarparkStaffView | null;
  /** Answers the problem, or null when it was saved. */
  readonly onSave: (details: CarParkDetails) => Promise<Problem | null>;
}

/** Adds a car park or changes one. A new one starts off the public website. */
function Fields({
  draft,
  existing,
  onRestart,
  onSave,
}: FormProps & { readonly onRestart: () => void }) {
  const id = useId();
  const [kept] = useState(() => draft.read());
  const saved = savedOf(existing);
  const start = kept ?? saved;
  const [name, setName] = useState(start.name);
  const [place, setPlace] = useState(start.place);
  const [count, setCount] = useState(start.count);
  const [inUse, setInUse] = useState(start.inUse);
  const [isPublic, setIsPublic] = useState(start.isPublic);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const typed: CarParkDraft = { count, inUse, isPublic, name, place };
  const changed = JSON.stringify(typed) !== JSON.stringify(saved);
  useKeepDraft(draft, changed ? typed : null);

  async function save(event: FormEvent) {
    event.preventDefault();
    const spaceCount = spaces(count);
    if (!(name.trim() && place.trim())) {
      setMessage("Give the car park a name and say where it is.");
      return;
    }
    if (spaceCount === undefined) {
      setMessage(
        "Write the number of spaces in digits, or leave it empty if nobody has counted."
      );
      return;
    }
    setMessage(null);
    setSaving(true);
    const problem = await onSave({
      in_use: inUse,
      is_public: isPublic,
      name: name.trim(),
      place: place.trim(),
      space_count: spaceCount,
    });
    if (problem === null) {
      draft.clear();
    } else {
      if (problem.kind === "conflict") {
        draft.clear(); // The next opening starts from what the other person saved.
      }
      setSaving(false);
      setMessage(problemMessage(problem));
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(event) => void save(event)}
    >
      {kept ? <DraftNotice onClear={onRestart} /> : null}
      {/* Only the fields scroll, so Save stays in sight above the keyboard. */}
      <fieldset
        className="-mx-1 flex max-h-[62dvh] min-w-0 flex-col gap-4 overflow-y-auto px-1"
        disabled={saving}
      >
        <label className="flex flex-col gap-1" htmlFor={`${id}-name`}>
          Name
          <input
            autoComplete="off"
            className={FIELD}
            id={`${id}-name`}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${id}-place`}>
          Where it is
          <input
            autoComplete="off"
            className={FIELD}
            id={`${id}-place`}
            maxLength={200}
            onChange={(event) => setPlace(event.target.value)}
            value={place}
          />
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${id}-count`}>
          Number of spaces, if counted
          <input
            autoComplete="off"
            className={FIELD}
            id={`${id}-count`}
            inputMode="numeric"
            onChange={(event) => setCount(event.target.value)}
            value={count}
          />
        </label>
        <label className="flex min-h-11 items-center gap-3">
          <input
            checked={inUse}
            className="size-6"
            onChange={(event) => setInUse(event.target.checked)}
            type="checkbox"
          />
          In use
        </label>
        <label className="flex min-h-11 items-center gap-3">
          <input
            checked={isPublic}
            className="size-6"
            onChange={(event) => setIsPublic(event.target.checked)}
            type="checkbox"
          />
          Show it on the public website
        </label>
      </fieldset>
      {message ? (
        <p className="text-pwa-bad font-semibold" role="alert">
          {message}
        </p>
      ) : null}
      <button className={PRIMARY_BUTTON} disabled={saving} type="submit">
        {saving ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
