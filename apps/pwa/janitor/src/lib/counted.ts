import type { CountedWork } from "@barrelsgd/pwa-kit/components/shared-phone";
import type { Person } from "@/lib/session";
import type { CountedJob } from "@/lib/work-queue";
import { jobsOf } from "@/lib/work-queue";

/**
 * The jobs a press would delete, each under its owner's name. A phone knows the name
 * of the people it has just asked the server about (`known`), and nobody else's.
 */
export function countedFor(
  whose: (ownerId: string) => boolean,
  known: readonly (Person | null)[]
): (CountedJob & CountedWork)[] {
  return jobsOf(whose).map((job) => {
    const owner = known.find((person) => person?.id === job.ownerId);
    return { ...job, name: owner ? owner.fullName || owner.email : null };
  });
}
