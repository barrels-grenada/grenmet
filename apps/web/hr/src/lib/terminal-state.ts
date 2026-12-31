import type { TerminalImportPublic } from "@barrelsgd/api-client";

export interface TerminalState {
  message: string;
  status: "idle" | "done" | "error";
}

export const TERMINAL_IDLE: TerminalState = { status: "idle", message: "" };

/** The API reads at most 1 MB and 1000 lines. */
export const TERMINAL_FILE_LIMIT_BYTES = 1024 * 1024;
export const TERMINAL_FILE_TOO_LARGE =
  "The file is larger than 1 MB. Export fewer days and upload each part.";
export const TERMINAL_NAME_MAX = 60;

export interface TerminalImportState extends TerminalState {
  result?: Pick<
    TerminalImportPublic,
    "duplicates" | "errors" | "new_punches" | "outcomes"
  >;
  terminal?: string;
}
