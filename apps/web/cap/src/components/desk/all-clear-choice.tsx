import { useId, useState } from "react";

/**
 * Shown only for a text that carries the All Clear mark. Such a text warns of nothing, so
 * a warning written over it would be missing from the weather site. The desk does not
 * choose: neither answer is set, and the draft is saved only after one is.
 */
export function AllClearChoice({
  onChange,
  value,
}: {
  readonly onChange: (stillAllClear: boolean) => void;
  /** Undefined for a text without the mark: nothing is asked. */
  readonly value: boolean | null | undefined;
}) {
  const id = useId();
  // A yes that a change of the text takes back is said, also to a screen reader.
  const [seen, setSeen] = useState(value);
  const [takenBack, setTakenBack] = useState(false);
  if (seen !== value) {
    setSeen(value);
    setTakenBack(seen === true && value === null);
  }
  if (value === undefined) return null;
  const answers = [
    [true, "Yes. It warns of nothing, so the weather site does not list it."],
    [false, "No, it warns. The All Clear mark is taken off."],
  ] as const;
  return (
    <fieldset
      aria-labelledby={`${id}-question`}
      className="border-warning bg-warning-soft text-body-sm text-warning-soft-foreground rounded-lg border p-3"
    >
      <p className="font-semibold" id={`${id}-question`}>
        This text is marked as an All Clear: the danger is over. Is it still
        one?
      </p>
      <p aria-live="polite" className="font-semibold">
        {takenBack ? "The text or its level changed, so answer again." : null}
      </p>
      {answers.map(([answer, words]) => (
        <label className="flex min-h-11 items-center gap-3" key={words}>
          <input
            checked={value === answer}
            className="size-5 shrink-0"
            name={`${id}-all-clear`}
            onChange={() => onChange(answer)}
            type="radio"
          />
          {words}
        </label>
      ))}
    </fieldset>
  );
}
