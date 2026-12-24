import type {
  JanitorialBuilding,
  SupervisorProblem,
} from "@barrelsgd/api-client";
import Link from "next/link";
import { Panel, PanelEmpty } from "@/app/(admin)/_components/panel";
import {
  isPartial,
  newProblems,
  PROBLEM_LABELS,
  problemCount,
  problemsHref,
  problemTime,
} from "@/lib/janitorial/problems";

const SHOWN = 3;

/** The newest reports nobody has taken on in these buildings, each one tap away. */
export function NewProblems({
  buildings,
  now,
  problems,
}: {
  buildings: Pick<JanitorialBuilding, "id" | "name">[];
  now: string;
  /** Open reports of every building in scope, newest first. */
  problems: SupervisorProblem[];
}) {
  const names = new Map(buildings.map(({ id, name }) => [id, name]));
  const here = newProblems(problems).filter((problem) =>
    names.has(problem.buildingId)
  );
  return (
    <Panel
      action={{ href: problemsHref({ status: "open" }), label: "All problems" }}
      description="Reported by cleaners and visitors at this airport."
      title={
        here.length > 0
          ? `New problems, ${problemCount(here.length, isPartial(problems))}`
          : "New problems"
      }
    >
      {here.length === 0 ? (
        <PanelEmpty>
          {isPartial(problems)
            ? "None among the newest reports. Open all problems to see the older ones."
            : "No new problems."}
        </PanelEmpty>
      ) : (
        <ul className="divide-border divide-y">
          {here.slice(0, SHOWN).map((problem) => (
            <li key={problem.id}>
              <Link
                className="hover:bg-muted focus-visible:ring-ring block rounded-md py-2 text-sm outline-none focus-visible:ring-2"
                href={problemsHref({ problem: problem.id, status: "open" })}
              >
                <span className="block font-medium">
                  {PROBLEM_LABELS[problem.category]}
                </span>
                <span className="block break-words">
                  {problem.areaName}, {names.get(problem.buildingId)}
                </span>
                <span className="block tabular-nums">
                  {problemTime(problem.reportedAt, now)}
                  {problem.scannedAt ? ", sent late" : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
