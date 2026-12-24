import { Button, ErrorLine, Panel } from "@/components/ui";
import { plural } from "@/lib/clock";
import type { Work } from "@/lib/use-work";
import type { BusJob } from "@/lib/work-payload";
import { jobText, refusalText } from "@/lib/work-queue";

function what(jobs: readonly BusJob[]): string {
  const marks = jobs.filter((job) => job.payload.type === "mark").length;
  if (marks === jobs.length) {
    return jobs.every(
      (job) => job.payload.type === "mark" && job.payload.mark.step === "stop"
    )
      ? plural(marks, "stop")
      : plural(marks, "mark");
  }
  return jobs.every((job) => job.payload.type === "check-in")
    ? plural(jobs.length, "check-in")
    : plural(jobs.length, "item");
}

/** "2 stops waiting to send", or null when nothing waits. */
export function waitingText(jobs: readonly BusJob[]): string | null {
  const waiting = jobs.filter((job) => job.status === "pending");
  return waiting.length === 0
    ? null
    : `${what(waiting)} ${waiting.length === 1 ? "is" : "are"} waiting to send`;
}

/** What signing out would delete, or null: "1 stop is waiting to send, 1 mark not accepted". */
export function unsentText(jobs: readonly BusJob[]): string | null {
  const refused = jobs.filter((job) => job.status === "rejected");
  const parts = [
    waitingText(jobs),
    refused.length > 0 ? `${what(refused)} not accepted` : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * What the phone still has to send, and what was refused. A refusal and work
 * that got too old stay until the person has read them.
 */
export function WaitingWork({
  quiet = false,
  work,
}: {
  /** Leaves out what waits, for a screen where a short wait is no news. */
  readonly quiet?: boolean;
  readonly work: Work;
}) {
  const waiting = work.jobs.filter((job) => job.status === "pending");
  const refused = work.jobs.filter((job) => job.status === "rejected");
  return (
    <>
      {refused.length > 0 ? (
        <Panel bad>
          <ErrorLine>{`${what(refused)} not accepted`}</ErrorLine>
          <ul className="mt-2 flex flex-col gap-2">
            {refused.map((job) => (
              <li key={job.key}>
                <span className="font-semibold">{jobText(job)}.</span>{" "}
                {refusalText(job)}
              </li>
            ))}
          </ul>
          <p className="mt-2 mb-3">Tell Transport if this is wrong.</p>
          <Button
            onPress={() => {
              for (const job of refused) {
                work.outbox?.dismiss(job.key);
              }
            }}
          >
            I have read this
          </Button>
        </Panel>
      ) : null}
      {work.expired.length > 0 ? (
        <Panel bad>
          <ErrorLine>{`${what(work.expired)} never sent`}</ErrorLine>
          <p className="mt-2 mb-3">
            {work.expired.map(jobText).join(", ")}. There was no signal for more
            than 12 hours. Tell Transport.
          </p>
          <Button onPress={work.forgetExpired}>I have read this</Button>
        </Panel>
      ) : null}
      {quiet || waiting.length === 0 ? null : (
        <Panel>
          <p className="text-lg leading-snug font-semibold" role="status">
            {waitingText(work.jobs)}
          </p>
          <p>
            {waiting.map(jobText).join(", ")}.{" "}
            {waiting.length === 1
              ? "It goes out by itself with this time."
              : "They go out by themselves with these times."}
          </p>
        </Panel>
      )}
    </>
  );
}
