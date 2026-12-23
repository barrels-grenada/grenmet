"use client";

import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useSyncExternalStore } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import { WaitingIcon } from "@/components/icons";
import type { WorkJobOf, WorkPayload } from "@/lib/work-queue";
import { heldJobs, jobLabel, refusalMessage } from "@/lib/work-queue";

const NO_JOBS: readonly WorkJobOf[] = [];
const noSubscribe = () => () => undefined;
const noJobs = () => NO_JOBS;

/** The queue's jobs as a stable snapshot (the outbox hands back the same array until it changes). */
export function useJobs(
  queue: WorkOutbox<WorkPayload> | null | undefined
): readonly WorkJobOf[] {
  return useSyncExternalStore(
    queue ? queue.subscribe : noSubscribe,
    queue ? queue.list : noJobs,
    noJobs
  );
}

/**
 * What the server refused after the phone had said "saved", and how much still
 * waits to send. The areas and reports themselves say which. Nothing when the
 * queue is empty.
 */
export function WaitingWork(props: {
  readonly queue: WorkOutbox<WorkPayload>;
}) {
  const { queue } = props;
  const jobs = useJobs(queue);
  const held = heldJobs(jobs);
  const waiting =
    jobs.filter((job) => job.status === "pending").length - held.length;
  const refused = jobs.filter((job) => job.status === "rejected");
  if (jobs.length === 0) {
    return null;
  }
  return (
    <section aria-label="Waiting to send" className="flex flex-col gap-3">
      {refused.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {refused.map((job) => (
            <li
              className="border-pwa-bad flex flex-col gap-3 rounded-xl border-2 p-4"
              key={job.key}
            >
              <span className="text-lg" role="alert">
                <b className="text-pwa-bad block">{jobLabel(job.payload)}</b>
                {refusalMessage(job.rejectCode)}
              </span>
              <button
                className={SECONDARY_BUTTON}
                onClick={() => queue.dismiss(job.key)}
                type="button"
              >
                Dismiss
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {held.length > 0 ? (
        <p
          className="bg-pwa-surface rounded-xl p-4 text-lg break-words"
          role="status"
        >
          {held
            .filter((job) => job.payload.type === "report")
            .map((job) => jobLabel(job.payload))
            .join(". ")}
          . Only on this phone: your shift was over before it could send. Tell
          your supervisor.
        </p>
      ) : null}
      {waiting > 0 ? (
        <p
          className="flex items-center gap-2 text-base font-semibold"
          role="status"
        >
          <WaitingIcon />
          {`${waiting} waiting to send. It sends by itself.`}
        </p>
      ) : null}
    </section>
  );
}
