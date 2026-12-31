export interface AddStaffState {
  /** The person who was added, for the next step. */
  addedId?: string;
  message: string;
  status: "idle" | "done" | "error";
}

export const ADD_STAFF_IDLE: AddStaffState = { message: "", status: "idle" };
