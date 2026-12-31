import type { AviationIssue } from "@barrelsgd/api-client";

/** What the METAR, SPECI and TAF coding rules say about a text; null before a check. */
export function CodingFindings({ issues }: { issues: AviationIssue[] | null }) {
  if (issues === null) return null;
  if (issues.length === 0) {
    return <p className="text-xs">Coding check: no findings.</p>;
  }
  return (
    <ul aria-label="Coding findings" className="space-y-2 text-xs">
      {issues.map((issue) => (
        <li
          className={
            issue.severity === "error"
              ? "border-destructive/30 border-l-destructive bg-destructive/5 rounded-md border border-l-4 px-3 py-2"
              : "border-border border-l-warning bg-card rounded-md border border-l-4 px-3 py-2"
          }
          key={`${issue.code}-${issue.group ?? ""}-${issue.message}`}
        >
          <p>
            <strong>{issue.severity === "error" ? "Error" : "Note"}</strong>
            {issue.group ? (
              <>
                {" · "}
                <code className="font-mono">{issue.group}</code>
              </>
            ) : null}
            {": "}
            {issue.message}
          </p>
          <p className="text-muted-foreground">
            {issue.code} · {issue.rule}
          </p>
        </li>
      ))}
    </ul>
  );
}
