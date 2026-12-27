"use client";

import type { CarparkStaffView } from "@barrelsgd/api-client";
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

/** Adds a car park or changes one. A new one starts off the public website. */
export function CarParkForm({
  existing,
  onSave,
}: {
  readonly existing: CarparkStaffView | null;
  /** Answers the problem, or null when it was saved. */
  readonly onSave: (details: CarParkDetails) => Promise<Problem | null>;
}) {
  const id = useId();
  const [name, setName] = useState(existing?.name ?? "");
  const [place, setPlace] = useState(existing?.place ?? "");
  const [count, setCount] = useState(existing?.space_count?.toString() ?? "");
  const [inUse, setInUse] = useState(existing?.in_use ?? true);
  const [isPublic, setIsPublic] = useState(existing?.is_public ?? false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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
    if (problem) {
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
