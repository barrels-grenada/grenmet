import { SECONDARY_BUTTON } from "@/components/buttons";
import type { WorkJobOf } from "@/lib/work-queue";
import { jobLabel } from "@/lib/work-queue";

/**
 * Work of the signed-in person that waited 12 hours for a signal and is gone. The
 * screen had said it would send by itself, so this stays on every tab until read.
 */
export function DroppedWork(props: {
  readonly jobs: readonly WorkJobOf[];
  readonly onRead: () => void;
}) {
  if (props.jobs.length === 0) {
    return null;
  }
  const counts = new Map<string, number>();
  for (const { payload } of props.jobs) {
    const label = jobLabel(payload);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return (
    <section className="border-pwa-bad flex flex-col gap-3 rounded-xl border-2 p-4">
      <div className="flex flex-col gap-2 text-lg" role="alert">
        <b className="text-pwa-bad">Not sent</b>
        <ul className="list-disc pl-5 font-semibold break-words">
          {[...counts].map(([label, count]) => (
            <li key={label}>{count > 1 ? `${label} (${count})` : label}</li>
          ))}
        </ul>
        <p>
          This waited more than 12 hours for a signal and is deleted from this
          phone. Do it again if you still can, or tell your supervisor.
        </p>
      </div>
      <button className={SECONDARY_BUTTON} onClick={props.onRead} type="button">
        OK
      </button>
    </section>
  );
}
