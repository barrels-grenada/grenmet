import type { BalanceImportResult } from "@barrelsgd/api-client";

/** The API caps the CSV at 500,000 characters; a bigger upload is stopped early. */
export const CSV_MAX_CHARS = 500_000;

export interface BalanceImportState {
  message: string;
  result?: BalanceImportResult;
  status: "idle" | "done" | "error";
}

export const BALANCE_IMPORT_IDLE: BalanceImportState = {
  message: "",
  status: "idle",
};
