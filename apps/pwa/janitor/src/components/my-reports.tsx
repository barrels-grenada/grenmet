"use client";

import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useCallback, useEffect, useRef, useState } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import { TickIcon, WaitingIcon } from "@/components/icons";
import { Foot, ScreenTitle } from "@/components/screen-parts";
import { useJobs, WaitingWork } from "@/components/waiting-work";
import { loadMyProblems } from "@/lib/cleaner-api";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { ReportView } from "@/lib/reports";
import { reportView, waitingReports } from "@/lib/reports";
import type { JanitorSession } from "@/lib/session";
import { dayTimeText } from "@/lib/times";
import type { WorkPayload } from "@/lib/work-queue";

function statusLine(report: ReportView, now: Date) {
  if (report.state === "sorted") {
    return (
      <>
        <TickIcon />
        {report.sortedAt
          ? `Sorted ${dayTimeText(report.sortedAt, now)}`
          : "Sorted"}
      </>
    );
  }
  if (report.state === "waiting") {
    return (
      <>
        <WaitingIcon />
        Waiting to send
      </>
    );
  }
  if (report.state === "late") {
    return (
      <>
        <WaitingIcon />
        Only on this phone. Your shift was over before it could send. Tell your
        supervisor.
      </>
    );
  }
  const since = report.handledSince
    ? `, since ${dayTimeText(report.handledSince, now)}`
    : "";
  return (
    <>
      <WaitingIcon />
      <span className="min-w-0 break-words">
        {report.handler
          ? `With ${report.handler}${since}`
          : "Sent to your supervisor"}
      </span>
    </>
  );
}

export function ReportRow(props: {
  readonly now: Date;
  readonly report: ReportView;
}) {
  const { report } = props;
  const photos =
    report.photos === 1 ? ", 1 photo" : `, ${report.photos} photos`;
  return (
    <li className="border-pwa-rule flex flex-col gap-1 border-t py-4 text-base last:border-b">
      <h4 className="text-lg leading-snug font-bold break-words">
        {report.kind}, {report.areaName}
      </h4>
      {report.words ? <p className="break-words">{report.words}</p> : null}
      <p className="text-pwa-muted">
        Reported {dayTimeText(report.reportedAt, props.now)}
        {report.photos > 0 ? photos : ""}
      </p>
      <p className="flex items-center gap-2 font-semibold">
        {statusLine(report, props.now)}
      </p>
      {report.answer ? (
        <p className="bg-pwa-surface mt-2 rounded-xl p-4 break-words">
          <span className="text-pwa-muted block">Your supervisor's answer</span>
          {report.answer}
        </p>
      ) : null}
    </li>
  );
}

/**
 * The cleaner's own reports: not sorted yet first (with those still on this
 * phone), then the sorted ones. A list that was loaded once stays when a later
 * load has no signal.
 */
export function MyReports(props: {
  /** A report can be made: today's areas are known. */
  readonly canReport?: boolean;
  /** What was loaded before the tab was left. */
  readonly known?: readonly ReportView[] | null;
  readonly notice?: string | null;
  readonly now?: () => Date;
  readonly onKnown?: (reports: readonly ReportView[]) => void;
  readonly onReport?: () => void;
  readonly queue?: WorkOutbox<WorkPayload> | null;
  readonly session: JanitorSession;
  readonly takeFocus?: boolean;
}) {
  const { onKnown, session } = props;
  const [reports, setReports] = useState<readonly ReportView[] | null>(
    props.known ?? null
  );
  const [problem, setProblem] = useState<Problem | null>(null);
  const jobs = useJobs(props.queue);
  const waiting = waitingReports(jobs);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const outcome = await loadMyProblems(session);
    if (!mounted.current) {
      return;
    }
    if (outcome.ok) {
      const next = outcome.value.map(reportView);
      setReports(next);
      setProblem(null);
      onKnown?.(next);
      return;
    }
    setProblem(outcome.problem);
  }, [session, onKnown]);

  // Load on opening, and again when a waiting report has gone out.
  const waitingCount = waiting.length;
  const lastWaiting = useRef<number | null>(null);
  useEffect(() => {
    if (lastWaiting.current === null || waitingCount < lastWaiting.current) {
      void refresh();
    }
    lastWaiting.current = waitingCount;
  }, [refresh, waitingCount]);

  const now = props.now?.() ?? new Date();
  const open = [
    ...waiting,
    ...(reports ?? []).filter((report) => report.state !== "sorted"),
  ];
  const sorted = (reports ?? []).filter((report) => report.state === "sorted");

  return (
    <section
      aria-labelledby="my-reports-title"
      className="flex flex-1 flex-col gap-5"
    >
      <ScreenTitle id="my-reports-title" takeFocus={props.takeFocus ?? false}>
        My reports
      </ScreenTitle>
      {props.notice ? (
        <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
          {props.notice}
        </p>
      ) : null}
      {props.queue && jobs.some((job) => job.status === "rejected") ? (
        <WaitingWork queue={props.queue} />
      ) : null}
      {reports === null && !problem ? (
        <p className="text-pwa-muted text-lg" role="status">
          Loading your reports…
        </p>
      ) : null}
      {problem ? (
        <div className="flex flex-col gap-3">
          <p className="text-pwa-bad text-lg" role="alert">
            {problemMessage(problem)}
          </p>
          <button
            className={reports === null ? PRIMARY_BUTTON : SECONDARY_BUTTON}
            onClick={() => {
              setProblem(null);
              void refresh();
            }}
            type="button"
          >
            Try again
          </button>
        </div>
      ) : null}
      {reports !== null && open.length === 0 && sorted.length === 0 ? (
        <p className="text-lg" role="status">
          You have not reported anything yet.
        </p>
      ) : null}
      {open.length > 0 ? (
        <section aria-labelledby="open-reports">
          <h3 className="mb-2 text-lg font-semibold" id="open-reports">
            Not sorted yet, {open.length}
          </h3>
          <ul>
            {open.map((report) => (
              <ReportRow key={report.id} now={now} report={report} />
            ))}
          </ul>
        </section>
      ) : null}
      {sorted.length > 0 ? (
        <section aria-labelledby="sorted-reports">
          <h3 className="mb-2 text-lg font-semibold" id="sorted-reports">
            Sorted
          </h3>
          <ul>
            {sorted.map((report) => (
              <ReportRow key={report.id} now={now} report={report} />
            ))}
          </ul>
        </section>
      ) : null}
      {props.onReport ? (
        <Foot aboveTabs>
          {props.canReport ? (
            <button
              className={SECONDARY_BUTTON}
              onClick={props.onReport}
              type="button"
            >
              Report a problem
            </button>
          ) : (
            <p className="text-pwa-muted text-base">
              You can report a problem when you have a shift with areas.
            </p>
          )}
        </Foot>
      ) : null}
    </section>
  );
}
