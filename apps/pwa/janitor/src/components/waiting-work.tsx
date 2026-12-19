"use client";

import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useSyncExternalStore } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import type { WorkJobOf, WorkPayload } from "@/lib/work-queue";
import { jobLabel, refusalMessage } from "@/lib/work-queue";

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
 * What is waiting to send, and what the server refused after the phone had
 * said "saved". Shown above the area list; nothing when the queue is empty.
 */
export function WaitingWork(props: {
  readonly queue: WorkOutbox<WorkPayload>;
}) {
  const { queue } = props;
  const jobs = useJobs(queue);
  const waiting = jobs.filter((job) => job.status === "pending");
  const refused = jobs.filter((job) => job.status === "rejected");
  if (jobs.length === 0) {
    return null;
  }
  return (
    <section
      aria-label="Waiting to send"
      className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4"
    >
      {waiting.length > 0 ? (
        <p className="text-lg font-semibold" role="status">
          {`${waiting.length} waiting to send. It sends when you have signal.`}
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {waiting.map((job) => (
          <li className="text-base" key={job.key}>
            {jobLabel(job.payload)}
          </li>
        ))}
        {refused.map((job) => (
          <li className="flex flex-col gap-2" key={job.key}>
            <span className="text-pwa-bad text-base" role="alert">
              {jobLabel(job.payload)}: {refusalMessage(job.rejectCode)}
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
    </section>
  );
}
