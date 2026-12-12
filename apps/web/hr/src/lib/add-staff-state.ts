export interface AddStaffState {
  message: string;
  status: "idle" | "done" | "error";
}

export const ADD_STAFF_IDLE: AddStaffState = { message: "", status: "idle" };
