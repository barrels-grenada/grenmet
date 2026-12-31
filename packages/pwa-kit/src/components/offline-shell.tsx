"use client";

import { useEffect } from "react";
import { reportError } from "../lib/report-error";

/**
 * Registers `/sw.js`, which keeps the app's own page and files on the phone so that
 * it opens without internet and can say so. It never holds an answer of the API.
 */
export function OfflineShell({
  app,
  enabled,
}: {
  /** The app's registry key, for its error reports. */
  readonly app: string;
  /** False in development, where files change. */
  readonly enabled: boolean;
}) {
  useEffect(() => {
    if (!(enabled && "serviceWorker" in navigator)) {
      return;
    }
    navigator.serviceWorker
      .register("/sw.js")
      .catch((error: unknown) => reportError(error, `${app}-offline-shell`));
  }, [app, enabled]);
  return null;
}
