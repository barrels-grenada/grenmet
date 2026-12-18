export interface TerminalState {
  message: string;
  status: "idle" | "done" | "error";
}

export const TERMINAL_IDLE: TerminalState = { status: "idle", message: "" };
