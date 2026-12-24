import { useEffect, useState, useSyncExternalStore } from "react";
import { timeNow } from "@/lib/clock";

const TICK_MS = 5000;

/** Calls `run` when the phone comes back: the app is opened again, or the signal returns. */
export function onReturn(run: () => void): () => void {
  const visible = () => {
    if (document.visibilityState === "visible") {
      run();
    }
  };
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("online", run);
  return () => {
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("online", run);
  };
}

/** The corrected time, renewed every few seconds and when the app is opened again. */
export function useNow(): Date {
  const [now, setNow] = useState(timeNow);
  useEffect(() => {
    const renew = () => setNow(timeNow());
    const timer = window.setInterval(renew, TICK_MS);
    const stop = onReturn(renew);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);
  return now;
}

function watchOnline(notify: () => void): () => void {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

/** False while the phone itself reports no network. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    watchOnline,
    () => navigator.onLine,
    () => true
  );
}
