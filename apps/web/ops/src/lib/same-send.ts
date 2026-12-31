import { useRef } from "react";

/**
 * For a form that stays on its page and is sent more than once. The same content
 * sent again carries the same id and time, so a send without an answer can be
 * repeated without making a second record; other content gets new ones.
 */
export function useSameSend(clock: () => number = Date.now) {
  const last = useRef<{ at: string; id: string; sent: string }>(null);
  return {
    /** The id and time for this content. */
    for(sent: string) {
      if (last.current?.sent !== sent) {
        const at = new Date(clock()).toISOString();
        last.current = { at, id: crypto.randomUUID(), sent };
      }
      return last.current;
    },
    /** It went in: the same content is a new record from now on. */
    wentIn() {
      last.current = null;
    },
  };
}
