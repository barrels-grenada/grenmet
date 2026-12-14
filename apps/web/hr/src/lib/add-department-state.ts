export interface AddDepartmentState {
  message: string;
  status: "idle" | "done" | "error";
}

export const ADD_DEPARTMENT_IDLE: AddDepartmentState = {
  message: "",
  status: "idle",
};
