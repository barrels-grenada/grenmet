"use client";

import type {
  JobImportDepartment,
  JobImportPreview,
  ResponseError,
  TypedJob,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { reportError } from "@/lib/report-error";
import { importJobs, JOB_ROLES_KEY, readJobImport } from "./setup-api";
import { useListChange } from "./use-list-change";

const names = (jobs: readonly TypedJob[]) =>
  jobs.map((job) => `${job.label} (${job.code})`).join(", ");
const DAY = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "UTC",
});
const count = (n: number) => (n === 1 ? "1 job" : `${n} jobs`);

/**
 * Adds the jobs of the airport structure to the departments that lack them. It shows
 * them first, and never changes or removes a job that somebody typed.
 */
export function JobImport({ organisationId }: { organisationId: string }) {
  const query = useQuery<JobImportPreview, ResponseError>({
    queryKey: [...JOB_ROLES_KEY, "import", organisationId],
    queryFn: () => readJobImport(organisationId),
  });
  useEffect(() => {
    if (query.error) reportError(query.error, "job-import");
  }, [query.error]);
  if (query.isPending) {
    return <p role="status">Comparing with the airport structure…</p>;
  }
  if (!query.data) {
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert">The airport structure could not be compared.</p>
        <Button onClick={() => void query.refetch()} variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  const { departments, missing_departments, source_date } = query.data;
  const lacking = departments.filter((item) => item.missing.length > 0);
  if (!source_date) return null;
  const day = DAY.format(new Date(source_date));
  return (
    <section
      aria-label="Jobs from the airport structure"
      className="grid gap-3"
    >
      <h3 className="font-medium">Jobs from the airport structure</h3>
      {lacking.length === 0 ? (
        <p className="text-sm">
          Every department here has all the jobs of the structure of {day}.
        </p>
      ) : (
        <p className="text-sm">
          These departments lack jobs that are in the structure of {day}. Check
          them before you add them. Adding a job changes no other job and gives
          nobody access. Add them before you use a ready-made list, so that each
          level can include the one below.
        </p>
      )}
      {lacking.map((item) => (
        <DepartmentJobs
          department={item}
          // Another set of jobs is another proposal, so the ticks start again.
          key={`${item.department_id}:${JSON.stringify(item)}`}
        />
      ))}
      {missing_departments.length > 0 && (
        <p className="text-sm">
          Not here yet: {missing_departments.join(", ")}. Add these departments
          first, under Departments.
        </p>
      )}
    </section>
  );
}

function DepartmentJobs({ department }: { department: JobImportDepartment }) {
  const change = useListChange();
  // A job that may be here under another code is a question, so it is not ticked.
  const [codes, setCodes] = useState(() =>
    department.missing
      .filter((job) => job.maybe_same.length === 0)
      .map((job) => job.code)
  );
  const questions = department.missing.filter(
    (job) => job.maybe_same.length > 0
  ).length;
  return (
    <div ref={change.section} tabIndex={-1}>
      <details className="border-border rounded-lg border p-4">
        <summary className="cursor-pointer">
          <span className="font-medium">{department.name}</span>:{" "}
          {count(department.missing.length)} missing
          {questions > 0 && `, ${questions} to check`}
        </summary>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void change.run(
              () => importJobs(department.department_id, codes),
              department.name
            );
          }}
        >
          <fieldset className="grid min-w-0 gap-2" disabled={change.locked}>
            <legend className="mb-2 text-sm font-medium">Jobs to add</legend>
            {department.missing.map((job) => (
              <label className="flex items-start gap-2 text-sm" key={job.code}>
                <input
                  checked={codes.includes(job.code)}
                  className="mt-1"
                  onChange={(event) =>
                    setCodes((now) =>
                      event.target.checked
                        ? [...now, job.code]
                        : now.filter((code) => code !== job.code)
                    )
                  }
                  type="checkbox"
                />
                <span className="min-w-0">
                  {job.label}{" "}
                  <span className="text-muted-foreground break-all">
                    ({job.code})
                  </span>
                  {job.maybe_same.length > 0 && (
                    <span className="block">
                      Is this the same job as {names(job.maybe_same)}? Tick it
                      only if it is another one.
                    </span>
                  )}
                </span>
              </label>
            ))}
            <div className="mt-2">
              <Button disabled={codes.length === 0} type="submit">
                {codes.length === 0
                  ? "Nothing chosen"
                  : `Add ${count(codes.length)}`}
              </Button>
            </div>
          </fieldset>
          {department.switched_off.length > 0 && (
            <p className="text-sm">
              Switched off here, and left so: {names(department.switched_off)}.
            </p>
          )}
          {department.not_in_structure.length > 0 && (
            <p className="text-sm">
              Only here, not in the structure, and left as they are:{" "}
              {names(department.not_in_structure)}.
            </p>
          )}
          {change.message && <p role="alert">{change.message}</p>}
        </form>
        {change.prompt}
      </details>
    </div>
  );
}
