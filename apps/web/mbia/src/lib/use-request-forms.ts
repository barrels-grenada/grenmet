"use client";

import type { RequestFormsPublic } from "@barrelsgd/api-client";
import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";
import { loadRequestForms } from "@/lib/requests-api";

export type RequestForms =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; forms: RequestFormsPublic };

const NONE_OPEN: RequestFormsPublic = {
  kinds: [],
  airports: [],
  retention_days: 0,
};

/** Which forms are open today, with a way to ask again after a failure. */
export function useRequestForms(): [RequestForms, () => void] {
  const [state, setState] = useState<RequestForms>({ status: "loading" });
  const loading = state.status === "loading";
  useEffect(() => {
    if (!loading) {
      return;
    }
    let cancelled = false;
    loadRequestForms(env.NEXT_PUBLIC_API_URL)
      .then((forms) => {
        if (!cancelled) {
          setState({ status: "ready", forms: forms ?? NONE_OPEN });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          reportError(error, "mbia-request-forms");
          setState({ status: "failed" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loading]);
  return [state, () => setState({ status: "loading" })];
}
