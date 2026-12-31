"use client";

import type { CarparkStaffView } from "@barrelsgd/api-client";
import { DraftNotice } from "@barrelsgd/pwa-kit/components/draft-notice";
import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useKeepDraft } from "@barrelsgd/pwa-kit/lib/draft";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { FIELD, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/notice";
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
interface CarParkFields {
  readonly count: string;
  readonly inUse: boolean;
  readonly isPublic: boolean;
  readonly name: string;
  readonly place: string;
}

export interface CarParkDraft extends CarParkFields {
  readonly base?: {
    readonly fields: CarParkFields;
    readonly revision: number;
  };
}

function isFields(value: unknown): value is CarParkFields {
  const row = value as Partial<CarParkFields> | null;
  return (
    typeof row?.count === "string" &&
    typeof row.name === "string" &&
    typeof row.place === "string" &&
    typeof row.inUse === "boolean" &&
    typeof row.isPublic === "boolean"
  );
}

export function parseCarParkDraft(value: unknown): CarParkDraft | null {
  if (!isFields(value)) {
    return null;
  }
  const draft = value as CarParkDraft;
  return draft.base === undefined ||
    (typeof draft.base?.revision === "number" && isFields(draft.base.fields))
    ? draft
    : null;
}

function savedOf(existing: CarparkStaffView | null): CarParkFields {
  return {
    count: existing?.space_count?.toString() ?? "",
    inUse: existing?.in_use ?? true,
    isPublic: existing?.is_public ?? false,
    name: existing?.name ?? "",
    place: existing?.place ?? "",
  };
}

function reapply(
  saved: CarParkFields,
  typed: CarParkFields,
  before: CarParkFields
): CarParkFields {
  return {
    count: typed.count === before.count ? saved.count : typed.count,
    inUse: typed.inUse === before.inUse ? saved.inUse : typed.inUse,
    isPublic:
      typed.isPublic === before.isPublic ? saved.isPublic : typed.isPublic,
    name: typed.name === before.name ? saved.name : typed.name,
    place: typed.place === before.place ? saved.place : typed.place,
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
  const [review, setReview] = useState(
    kept?.base !== undefined && kept.base.revision !== existing?.revision
  );
  const [typed, setTyped] = useState<CarParkFields>(() => {
    if (review || !kept) {
      return saved;
    }
    return reapply(saved, kept, saved);
  });
  const { name, place, count, inUse, isPublic } = typed;
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const changed = JSON.stringify(typed) !== JSON.stringify(saved);
  const edited = changed
    ? {
        ...typed,
        base: existing
          ? { fields: saved, revision: existing.revision }
          : undefined,
      }
    : null;
  useKeepDraft(draft, review ? kept : edited);

  function reviewChanges() {
    if (kept?.base) {
      setTyped(reapply(saved, kept, kept.base.fields));
      setReview(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || review) {
      return;
    }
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
      {kept ? (
        <fieldset disabled={saving}>
          <DraftNotice onClear={onRestart}>
            {review
              ? "This car park changed. Review your edits before saving."
              : undefined}
          </DraftNotice>
          {review ? (
            <button
              className={SECONDARY_BUTTON}
              onClick={reviewChanges}
              type="button"
            >
              Review my changes
            </button>
          ) : null}
        </fieldset>
      ) : null}
      {/* Only the fields scroll, so Save stays in sight above the keyboard. */}
      <fieldset
        className="-mx-1 flex max-h-[62dvh] min-w-0 flex-col gap-4 overflow-y-auto px-1"
        disabled={saving || review}
      >
        <label className="flex flex-col gap-1" htmlFor={`${id}-name`}>
          Name
          <input
            autoComplete="off"
            className={FIELD}
            id={`${id}-name`}
            maxLength={80}
            onChange={(event) =>
              setTyped({ ...typed, name: event.target.value })
            }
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
            onChange={(event) =>
              setTyped({ ...typed, place: event.target.value })
            }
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
            onChange={(event) =>
              setTyped({ ...typed, count: event.target.value })
            }
            value={count}
          />
        </label>
        <label className="flex min-h-11 items-center gap-3">
          <input
            checked={inUse}
            className="size-6"
            onChange={(event) =>
              setTyped({ ...typed, inUse: event.target.checked })
            }
            type="checkbox"
          />
          In use
        </label>
        <label className="flex min-h-11 items-center gap-3">
          <input
            checked={isPublic}
            className="size-6"
            onChange={(event) =>
              setTyped({ ...typed, isPublic: event.target.checked })
            }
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
      <button
        className={PRIMARY_BUTTON}
        disabled={saving || review}
        type="submit"
      >
        {saving ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
