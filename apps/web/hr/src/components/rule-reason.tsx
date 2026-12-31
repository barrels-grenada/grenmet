import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { NOTE_MAX, RULE_REASON_MIN } from "@/lib/approval-shared";
import type { SetupFormState } from "@/lib/setup-form-state";

/** `rules`: the roster rules that this breaks; it then needs a reason. */
export type RuleState = SetupFormState & { rules?: string[] };

/** The roster rules in the way and the reason for going on; nothing without rules. */
export function RuleReason({
  id,
  label,
  state,
}: {
  id: string;
  label: string;
  state: RuleState;
}) {
  if (!state.rules?.length) {
    return null;
  }
  return (
    <div className="grid max-w-xl gap-3 rounded-lg border p-3 text-sm">
      <p role="alert">{state.message}</p>
      <ul aria-label="Roster rules" className="list-disc space-y-1 pl-5">
        {state.rules.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      <label htmlFor={`${id}-reason`}>
        {label}
        <Textarea
          aria-describedby={`${id}-help`}
          id={`${id}-reason`}
          maxLength={NOTE_MAX}
          minLength={RULE_REASON_MIN}
          name="rule_reason"
        />
      </label>
      <p className="text-muted-foreground" id={`${id}-help`}>
        Your name, the time, the rules and this reason are recorded.
      </p>
    </div>
  );
}
