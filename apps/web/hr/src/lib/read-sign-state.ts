export interface PublishState {
  message: string;
  status: "idle" | "error";
  /** What was typed, so a refused form keeps it. The file must be chosen again. */
  values: {
    departments: string[];
    dueOn: string;
    everyone: boolean;
    note: string;
    title: string;
  };
}

export const PUBLISH_IDLE: PublishState = {
  message: "",
  status: "idle",
  values: { departments: [], dueOn: "", everyone: false, note: "", title: "" },
};
