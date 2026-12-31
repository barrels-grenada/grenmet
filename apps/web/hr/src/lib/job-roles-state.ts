import type { SetupFormState } from "@/lib/setup-form-state";

/** `attempt` counts the answers, so that a used code never stays in its box. */
export interface JobRolesState extends SetupFormState {
  attempt: number;
}

export const JOB_ROLES_IDLE: JobRolesState = {
  attempt: 0,
  message: "",
  status: "idle",
};
