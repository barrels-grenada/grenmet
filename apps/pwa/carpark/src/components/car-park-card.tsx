"use client";

import type { CarparkFullness } from "@barrelsgd/api-client";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { HeardCarPark } from "@/lib/words";
import { currentLevel, LEVELS, lastRecord, levelLabel } from "@/lib/words";

/** What a car park is waiting for, or what went wrong with it. */
export type CardState =
  | { readonly kind: "saving"; readonly level: CarparkFullness }
  | {
      readonly kind: "failed";
      readonly problem: Problem;
      /**
       * The car park the message is about: a newer record ends it, and a change
       * ends a refusal. Null for a refusal until the list was read again, because
       * that reading shows the change that caused it.
       */
      readonly about: Pick<HeardCarPark, "recorded_at" | "revision"> | null;
    };

/** The answer got lost, so the server may have saved it all the same. */
const MAYBE_SAVED: ReadonlySet<Problem["kind"]> = new Set([
  "no-signal",
  "failed",
]);

/** Whether a failed tap still says something about the car park as it is now. */
function stillFailed(
  state: CardState | null,
  park: HeardCarPark
): state is Extract<CardState, { kind: "failed" }> {
  if (state?.kind !== "failed") {
    return false;
  }
  const { about, problem } = state;
  if (about === null) {
    return true;
  }
  return (
    about.recorded_at === park.recorded_at &&
    (problem.kind !== "conflict" || about.revision === park.revision)
  );
}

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
  readonly park: HeardCarPark;
  readonly state: CardState | null;
}) {
  const titleId = `car-park-${park.id}`;
  const saving = state?.kind === "saving" ? state.level : null;
  const current = currentLevel(park, now);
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
          {canRecord ? (
            <fieldset
              aria-label={`How full is ${park.name}?`}
              className="grid grid-cols-2 gap-2"
              disabled={saving !== null}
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
          ) : (
            <p className="text-lg font-semibold">
              {current === null ? "Not known" : levelLabel(current)}
            </p>
          )}
          <p aria-live="polite">
            {saving === null ? lastRecord(park, now) : "Saving…"}
          </p>
        </>
      ) : (
        <p>Not in use.</p>
      )}

      {stillFailed(state, park) ? (
        <p className="text-pwa-bad font-semibold" role="alert">
          {MAYBE_SAVED.has(state.problem.kind)
            ? "This may not be saved."
            : "Not saved."}{" "}
          {problemMessage(state.problem)}
        </p>
      ) : null}
    </section>
  );
}
