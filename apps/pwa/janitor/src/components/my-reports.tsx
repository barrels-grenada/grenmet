"use client";

import type { CleanerProblem } from "@barrelsgd/api-client";
import { useCallback, useEffect, useState } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import { CATEGORIES } from "@/components/problem-form";
import { loadMyProblems } from "@/lib/cleaner-api";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { JanitorSession } from "@/lib/session";

type Load =
  | { readonly name: "loading" }
  | { readonly name: "failed"; readonly problem: Problem }
  | { readonly name: "ready"; readonly reports: readonly CleanerProblem[] };

function kindLabel(report: CleanerProblem): string {
  return CATEGORIES.find((item) => item.id === report.category)?.label ?? "";
}

/** The cleaner's own reports and whether each is sorted (#2893). Online only. */
export function MyReports(props: {
  readonly onClose: () => void;
  readonly session: JanitorSession;
}) {
  const { session } = props;
  const [load, setLoad] = useState<Load>({ name: "loading" });

  const refresh = useCallback(async () => {
    const outcome = await loadMyProblems(session);
    setLoad(
      outcome.ok
        ? { name: "ready", reports: outcome.value }
        : { name: "failed", problem: outcome.problem }
    );
  }, [session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section
      aria-labelledby="my-reports-title"
      className="bg-pwa-surface flex flex-col gap-4 rounded-xl p-4"
    >
      <h3 className="text-lg font-semibold" id="my-reports-title">
        My reports
      </h3>
      {load.name === "loading" ? (
        <p className="text-pwa-muted text-lg" role="status">
          Loading your reports…
        </p>
      ) : null}
      {load.name === "failed" ? (
        <>
          <p className="text-pwa-bad text-lg" role="alert">
            {problemMessage(load.problem)}
          </p>
          <button
            className={PRIMARY_BUTTON}
            onClick={() => {
              setLoad({ name: "loading" });
              void refresh();
            }}
            type="button"
          >
            Try again
          </button>
        </>
      ) : null}
      {load.name === "ready" && load.reports.length === 0 ? (
        <p className="text-lg" role="status">
          You have not reported anything yet.
        </p>
      ) : null}
      {load.name === "ready" && load.reports.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {load.reports.map((report) => (
            <li
              className="border-pwa-rule flex flex-col gap-1 border-t-2 pt-3"
              key={report.id}
            >
              <span className="text-lg font-semibold">{report.areaName}</span>
              <span className="text-base">{kindLabel(report)}</span>
              <span className="text-base">{report.description}</span>
              <span className="text-pwa-muted text-base">
                {report.status === "resolved" ? "Sorted" : "Sent"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        className={SECONDARY_BUTTON}
        onClick={props.onClose}
        type="button"
      >
        Back
      </button>
    </section>
  );
}
