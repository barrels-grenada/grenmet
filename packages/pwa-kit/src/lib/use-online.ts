import { useEffect, useState } from "react";

/** False while the phone reports no network. True says nothing about the server. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const read = () => setOnline(navigator.onLine);
    read();
    window.addEventListener("online", read);
    window.addEventListener("offline", read);
    return () => {
      window.removeEventListener("online", read);
      window.removeEventListener("offline", read);
    };
  }, []);
  return online;
}

/** Runs `refresh` when the network is back, so what was read before is read again. */
export function useBackOnline(refresh: () => unknown): void {
  useEffect(() => {
    const again = () => void refresh();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [refresh]);
}
