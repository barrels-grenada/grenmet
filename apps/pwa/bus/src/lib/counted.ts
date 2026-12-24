import type { CountedWork } from "@barrelsgd/pwa-kit/components/shared-phone";
import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import type { Person } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-payload";
import type { CountedJob } from "@/lib/work-queue";
import { countedJob, jobsOf } from "@/lib/work-queue";

export type NamedJob = CountedJob & CountedWork;

export const nameOf = (person: Pick<Person, "email" | "fullName">) =>
  person.fullName || person.email;

/**
 * The jobs a press would delete, each under its owner's name. A phone knows the name
 * of the people it has just asked the server about (`known`), and nobody else's.
 * `open` is the queue in use: it also holds what the phone could not store.
 */
export function countedFor(
  whose: (ownerId: string) => boolean,
  known: readonly (Person | null)[],
  open?: WorkOutbox<WorkPayload> | null
): NamedJob[] {
  const stored = jobsOf(whose);
  const keys = new Set(stored.map((job) => job.key));
  const held = (open?.stored() ?? [])
    .filter((job) => whose(job.ownerId) && !keys.has(job.key))
    .map(countedJob);
  return [...stored, ...held].map((job) => {
    const owner = known.find((person) => person?.id === job.ownerId);
    return { ...job, name: owner ? nameOf(owner) : null };
  });
}
