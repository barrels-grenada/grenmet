import { useMemo, useSyncExternalStore } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import type { DroppedWork } from "@/lib/dropped-work";
import {
  droppedText,
  forgetDropped,
  onDroppedChange,
} from "@/lib/dropped-work";
import { dayTimeText } from "@/lib/times";
import { jobLabel, localStorageOrNull } from "@/lib/work-queue";

/** What to tell this person, and nobody else, about their work that was not sent. */
export function useDropped(personId: string | null): readonly DroppedWork[] {
  const text = useSyncExternalStore(
    onDroppedChange,
    () => droppedText(personId, localStorageOrNull()),
    () => "[]"
  );
  return useMemo(() => JSON.parse(text) as DroppedWork[], [text]);
}

/**
 * Work of the signed-in person that waited 12 hours for a signal and is gone. The
 * screen had said it would send by itself, so this stays on every tab until read.
 */
export function DroppedNotice(props: {
  readonly personId: string | null;
  readonly works: readonly DroppedWork[];
}) {
  const { personId, works } = props;
  if (personId === null || works.length === 0) {
    return null;
  }
  const groups = new Map<string, DroppedWork[]>();
  for (const work of works) {
    const label = jobLabel(work);
    groups.set(label, [...(groups.get(label) ?? []), work]);
  }
  const now = new Date();
  return (
    <section className="border-pwa-bad flex flex-col gap-3 rounded-xl border-2 p-4">
      <div className="flex flex-col gap-2 text-lg" role="alert">
        <b className="text-pwa-bad">Not sent</b>
        <ul className="list-disc pl-5 break-words">
          {[...groups].map(([label, same]) => (
            <li key={label}>
              <b>{same.length > 1 ? `${label} (${same.length})` : label}</b>{" "}
              <span>
                {same.map((work) => dayTimeText(work.storedAt, now)).join(", ")}
              </span>
            </li>
          ))}
        </ul>
        <p>
          This waited more than 12 hours for a signal and is deleted from this
          phone. Do it again if you still can, or tell your supervisor.
        </p>
      </div>
      <button
        className={SECONDARY_BUTTON}
        onClick={() => forgetDropped(personId, works, localStorageOrNull())}
        type="button"
      >
        OK
      </button>
    </section>
  );
}
