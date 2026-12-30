import { Button } from "@barrelsgd/ui/components/ui/button";
import type { TypedEntry } from "./eregister-typed";
import { KEPT_HOURS } from "./eregister-typed";

/** What the register shows for the hour of an offered entry. */
export type HeldState = "approved" | "draft" | "rejected";

const HELD_TEXT: Record<HeldState, string> = {
  approved:
    "The register already has an approved entry for this hour. Compare it with yours before you continue.",
  draft:
    "The register already has a draft for this hour. Compare it with yours before you continue.",
  rejected:
    "An entry for this hour was rejected. Ask why before you continue: it may be this one.",
};

const utc = (at: Date) => at.toISOString().slice(0, 16).replace("T", " ");

/** What was typed under this account here and never saved, to go on with or remove. */
export function TypedOffers({
  account,
  disabled,
  heldState,
  offers,
  onContinue,
  onRemove,
}: {
  /** The person of the account that this page belongs to. */
  account: string;
  disabled: boolean;
  /** What the register holds for the hour, as far as this page knows. */
  heldState: (entry: TypedEntry) => HeldState | null;
  offers: readonly TypedEntry[];
  onContinue: (entry: TypedEntry) => void;
  onRemove: (entry: TypedEntry) => void;
}) {
  return offers.map((entry) => {
    const hour = utc(entry.observedAt);
    const held = heldState(entry);
    return (
      <section
        aria-label={`Not saved: ${hour} UTC`}
        className="border-border border-l-warning flex flex-wrap items-center gap-3 rounded-lg border border-l-4 px-4 py-3 text-sm"
        key={entry.id}
      >
        <p className="min-w-60 flex-1">
          {entry.mine
            ? `You typed the observation of ${hour} UTC on this computer, and this page did not see it saved.`
            : `The observation of ${hour} UTC was typed on this computer in a page of ${account}, and not saved. Another person may have typed it.`}{" "}
          It was last changed at {utc(new Date(entry.lastTyped))} UTC. It is
          offered for {KEPT_HOURS} hours after that. Then it is removed the next
          time somebody opens the register in this browser.
          {entry.mine ? null : (
            <strong className="block font-medium">
              Did you type it? Continue only if you are {account} and every
              reading is yours.
            </strong>
          )}
          {held ? (
            <strong className="block font-medium">{HELD_TEXT[held]}</strong>
          ) : null}
        </p>
        <Button
          className="h-11"
          disabled={disabled}
          onClick={() => onContinue(entry)}
          type="button"
        >
          {entry.mine ? "Continue" : "I typed it, continue"} {hour.slice(11)}{" "}
          UTC
        </Button>
        <Button
          className="h-11"
          disabled={disabled}
          onClick={() => onRemove(entry)}
          type="button"
          variant="outline"
        >
          {entry.mine ? "Remove what I typed" : "Remove it"}
        </Button>
      </section>
    );
  });
}
