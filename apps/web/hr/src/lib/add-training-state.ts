export interface AddTrainingState {
  message: string;
  status: "idle" | "done" | "error";
}

export const ADD_TRAINING_IDLE: AddTrainingState = {
  message: "",
  status: "idle",
};
