export interface RosterEditState {
  message: string;
  /** `needs-reason`: the API found roster rule warnings; the form asks for a reason and is sent again. */
  status: "idle" | "done" | "error" | "needs-reason";
}

export const ROSTER_EDIT_IDLE: RosterEditState = {
  message: "",
  status: "idle",
};
