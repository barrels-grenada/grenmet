import { useEffect } from "react";
import { env } from "@/env";
import { reportError } from "@/lib/report-error";

/**
 * Registers the service worker that lets Bus open without signal
 * (`public/sw.js`). It holds the app's own files only, never an answer.
 */
export function OfflineShell() {
  useEffect(() => {
    if (!(env.OFFLINE_SHELL && "serviceWorker" in navigator)) {
      return;
    }
    navigator.serviceWorker
      .register("/sw.js")
      .catch((error: unknown) => reportError(error, "bus-offline-shell"));
  }, []);
  return null;
}
