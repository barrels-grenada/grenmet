"use client";

import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

/** The big, thumb-sized button every screen uses for its main action. */
export const PRIMARY_BUTTON =
  "bg-pwa-accent text-pwa-on-accent min-h-14 rounded-xl px-5 text-lg font-semibold disabled:opacity-60";
/** The quieter button next to it. */
export const SECONDARY_BUTTON =
  "border-pwa-rule min-h-14 rounded-xl border-2 px-5 text-lg font-semibold disabled:opacity-60";
/** A text field: 16 px or more so a phone does not zoom, tall enough for a thumb. */
export const FIELD =
  "border-pwa-rule bg-pwa-background text-pwa-text min-h-14 w-full rounded-xl border-2 px-4 text-lg";

/** A problem the person must read, with the way out (try again). */
export function ProblemNotice({
  onRetry,
  problem,
}: {
  readonly onRetry: (() => void) | null;
  readonly problem: Problem;
}) {
  return (
    <section className="flex flex-col gap-3">
      <p
        className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
        role="alert"
      >
        {problemMessage(problem)}
      </p>
      {onRetry ? (
        <button className={PRIMARY_BUTTON} onClick={onRetry} type="button">
          Try again
        </button>
      ) : null}
    </section>
  );
}

/** Shown while a list loads. */
export function Loading({ what }: { readonly what: string }) {
  return (
    <p className="text-pwa-muted text-lg" role="status">
      Loading {what}…
    </p>
  );
}

/** An empty list says so, and says what to do next. */
export function Empty({ children }: { readonly children: string }) {
  return (
    <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
      {children}
    </p>
  );
}
