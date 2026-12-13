import type { RosterWarningLine } from "@/lib/roster-warnings";

/** What was typed in the edit form, handed back so a refusal does not empty it. */
export interface RosterFormValues {
  from: string;
  people: string[];
  shift: string;
  to: string;
}

export interface RosterEditState {
  message: string;
  /** `needs-reason`: the API found roster rule warnings; the form asks for a reason and is sent again. */
  status: "idle" | "done" | "error" | "needs-reason";
  /** The edit form's fields after a refusal or a warning, so the person does not re-pick them. */
  values?: RosterFormValues;
  /** The specific roster rule warnings, listed before the reason is asked. */
  warnings?: RosterWarningLine[];
}

export const ROSTER_EDIT_IDLE: RosterEditState = {
  message: "",
  status: "idle",
};
