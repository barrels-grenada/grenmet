import type {
  PassAction,
  PassCheckPublic,
  PassInvalidReason,
  PassStatus,
} from "@barrelsgd/api-client";
import { longDay } from "@/lib/report-format";

export const STATUS_WORDS: Record<PassStatus, string> = {
  approved: "Approved, the card is not issued yet",
  changes_requested: "Sent back for corrections",
  expired: "Ended",
  issued: "Issued",
  lost: "Lost",
  refused: "Refused",
  replaced: "Replaced by a new card",
  returned: "Card handed in",
  revoked: "Revoked",
  submitted: "Waiting for a decision",
};

export const ACTION_WORDS: Record<PassAction, string> = {
  change_details: "Change of details",
  new: "New pass",
  other: "Something else",
  renewal: "Renewal",
  replacement: "Replacement card",
};

const REASON_WORDS: Record<PassInvalidReason, string> = {
  ended: "it has ended",
  left: "the holder is no longer in this organisation",
  lost: "it was reported lost",
  replaced: "it was replaced by a new card",
  returned: "the card was handed in",
  revoked: "it was revoked",
};

/** The answer at the gate, as one sentence. */
export function checkWords(pass: PassCheckPublic, number: string): string {
  if (pass.valid) {
    const until = pass.valid_to ? ` until ${longDay(pass.valid_to)}` : "";
    return `${number} is valid${until}. Level: ${pass.level}.`;
  }
  if (pass.reason) {
    return `${number} is not valid: ${REASON_WORDS[pass.reason]}.`;
  }
  return pass.valid_from
    ? `${number} is not valid yet. Its first day is ${longDay(pass.valid_from)}.`
    : `There is no pass with the number ${number}. Compare it with the card.`;
}
