import "server-only";
import type { RuleState } from "@/components/rule-reason";
import { NOTE_MAX, RULE_REASON_MIN } from "@/lib/approval-shared";
import { refused } from "@/lib/organisation-action";
import { ruleLines, ruleWarnings } from "@/lib/roster-rule-words";

/**
 * A write that the API holds back when it breaks roster rules: `rules` then has one
 * line for each and nothing is saved; the same write with a reason goes through.
 */
export async function withRules(
  write: () => Promise<void>
): Promise<{ rules: string[] }> {
  try {
    await write();
    return { rules: [] };
  } catch (error) {
    const warnings = ruleWarnings(error);
    if (warnings) {
      return { rules: ruleLines(warnings) };
    }
    throw error;
  }
}

/**
 * The answer with the rules that were shown before, when it is a refusal without its
 * own: the box with the typed reason is only on the page while its rules are.
 */
export function keepRules(previous: RuleState, next: RuleState): RuleState {
  return next.status === "error" && !next.rules
    ? { ...next, rules: previous.rules }
    : next;
}

/** What is wrong with a typed reason, or null; an empty one is asked for by the API. */
export function ruleReasonProblem(
  reason: string,
  previous: RuleState
): RuleState | null {
  if (
    !reason ||
    (reason.length >= RULE_REASON_MIN && reason.length <= NOTE_MAX)
  ) {
    return null;
  }
  return {
    ...refused(
      `Give a reason of ${RULE_REASON_MIN} to ${NOTE_MAX} characters.`
    ),
    rules: previous.rules,
  };
}
