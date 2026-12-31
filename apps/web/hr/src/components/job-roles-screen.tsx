import type { JobImportPreview } from "@barrelsgd/api-client";
import { JobImportForm } from "@/components/job-roles-forms";

/** Said to a person whom the API or the release switch refuses. */
export function JobRolesProblem({
  reason,
}: {
  reason: "not-granted" | "unavailable";
}) {
  return reason === "not-granted" ? (
    <p className="text-muted-foreground">
      Job roles are for Barrels administrators.
    </p>
  ) : (
    <p className="text-muted-foreground" role="alert">
      We could not load the job roles just now. Refresh the page to try again.
    </p>
  );
}

const DAY = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "UTC",
});

/** The jobs of the airport structure that departments lack; shown before anything is added. */
export function JobImport({
  orgSlug,
  preview,
}: {
  orgSlug: string;
  preview: JobImportPreview;
}) {
  if (!preview.source_date) {
    return null;
  }
  const day = DAY.format(new Date(preview.source_date));
  const lacking = preview.departments.filter(
    (department) => department.missing.length > 0
  );
  return (
    <section aria-labelledby="job-import" className="max-w-2xl space-y-2">
      <h2 className="text-lg font-semibold" id="job-import">
        Jobs from the airport structure
      </h2>
      <p className="text-sm">
        {lacking.length === 0
          ? `Every department here has all the jobs of the structure of ${day}.`
          : `These departments lack jobs that are in the structure of ${day}. Check them before you add them. Adding a job changes no other job and gives nobody access. Add them before you use a ready-made list, so that each level can include the one below.`}
      </p>
      {preview.departments.map((department) => (
        <JobImportForm
          department={department}
          key={department.department_id}
          orgSlug={orgSlug}
        />
      ))}
      {preview.missing_departments.length > 0 ? (
        <p className="text-sm">
          Not here yet: {preview.missing_departments.join(", ")}. Add these
          departments first, under Departments.
        </p>
      ) : null}
    </section>
  );
}
