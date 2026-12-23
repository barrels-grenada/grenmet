import { LINK, QUIET_LINK } from "@/components/safety/parts";
import type { IncidentIssues } from "@/lib/safety/load";
import { stepName } from "@/lib/safety/words";

/** On an incident: the safety issues raised from it, and the way to raise one. */
export function IncidentSafety({
  incidentId,
  org,
  result,
}: {
  incidentId: string;
  org: string;
  result: IncidentIssues;
}) {
  const base = `/${encodeURIComponent(org)}/safety`;
  let none = "No safety issue was raised from this incident.";
  if (result.failed) none = "The safety issues could not be checked now.";
  else if (result.more)
    none =
      "None of the newest 100 safety issues was raised from this incident.";
  return (
    <section
      aria-label="Safety"
      className="bg-card min-w-0 space-y-3 rounded-md border p-4 wrap-anywhere"
    >
      <h2 className="font-semibold">Safety</h2>
      {result.issues.length ? (
        <ul className="space-y-1 text-sm">
          {result.issues.map((issue) => (
            <li key={issue.id}>
              <a
                className={LINK}
                href={`${base}/${issue.programme}/${encodeURIComponent(issue.id)}`}
              >
                {issue.reference}: {issue.title}
              </a>
              , {stepName(issue.status).toLowerCase()}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">{none}</p>
      )}
      <a
        className={QUIET_LINK}
        href={`${base}/new?incident=${encodeURIComponent(incidentId)}`}
      >
        Raise a safety issue from this incident
      </a>
    </section>
  );
}
