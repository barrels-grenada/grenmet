"use client";

import type { CarparkFullness, CarparkStaffView } from "@barrelsgd/api-client";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import { LEVELS, lastRecord } from "@/lib/words";

/** What a car park is waiting for, or what went wrong with it. */
export type CardState =
  | { readonly kind: "saving"; readonly level: CarparkFullness }
  | { readonly kind: "failed"; readonly problem: Problem };

/** One car park: the current answer is the pressed button, and a tap changes it. */
export function CarParkCard({
  canRecord,
  now,
  onChange,
  onRecord,
  park,
  state,
}: {
  readonly canRecord: boolean;
  readonly now: number;
  /** null when this person may not change the car park itself. */
  readonly onChange: (() => void) | null;
  readonly onRecord: (level: CarparkFullness) => void;
  readonly park: CarparkStaffView;
  readonly state: CardState | null;
}) {
  const titleId = `car-park-${park.id}`;
  const saving = state?.kind === "saving" ? state.level : null;
  const current = park.is_current ? park.level : null;
  return (
    <section
      aria-labelledby={titleId}
      className="border-pwa-rule flex flex-col gap-3 rounded-xl border p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold break-words" id={titleId}>
            {park.name}
          </h2>
          <p className="text-pwa-muted break-words">
            {park.place}
            {park.space_count === null ? "" : `, ${park.space_count} spaces`}
          </p>
          <p className="text-pwa-muted">
            {park.is_public && park.in_use
              ? "Shown on the website"
              : "Not shown on the website"}
          </p>
        </div>
        {onChange ? (
          <button
            aria-label={`Change ${park.name}`}
            className="text-pwa-accent min-h-11 shrink-0 px-2 font-semibold"
            onClick={onChange}
            type="button"
          >
            Change
          </button>
        ) : null}
      </div>

      {park.in_use ? (
        <>
          <fieldset
            aria-label={`How full is ${park.name}?`}
            className="grid grid-cols-2 gap-2"
            disabled={!canRecord || saving !== null}
          >
            {LEVELS.map(({ label, level }) => {
              const pressed = (saving ?? current) === level;
              return (
                <button
                  aria-pressed={pressed}
                  className={`min-h-14 rounded-xl border-2 px-3 text-lg font-semibold ${
                    pressed
                      ? "border-pwa-accent bg-pwa-accent text-pwa-on-accent"
                      : "border-pwa-rule"
                  }`}
                  key={level}
                  onClick={() => onRecord(level)}
                  type="button"
                >
                  {label}
                </button>
              );
            })}
          </fieldset>
          <p aria-live="polite">
            {saving === null ? lastRecord(park, now) : "Saving…"}
          </p>
        </>
      ) : (
        <p>Not in use.</p>
      )}

      {state?.kind === "failed" ? (
        <p className="text-pwa-bad font-semibold" role="alert">
          Not saved. {problemMessage(state.problem)}
        </p>
      ) : null}
    </section>
  );
}
