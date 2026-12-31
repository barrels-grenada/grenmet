import type { CapAlertPublic } from "@barrelsgd/api-client";

export function AlertBadges({ alert }: { alert: CapAlertPublic }) {
  return (
    <span className="text-caption inline-flex flex-wrap gap-1.5">
      <span className="rounded-full border px-2 py-0.5 font-medium">
        {alert.lifecycle_state}
      </span>
      <span className="rounded-full border px-2 py-0.5">{alert.msg_type}</span>
      {alert.status === "Actual" ? null : (
        <span className="border-destructive text-destructive rounded-full border px-2 py-0.5 font-semibold">
          {alert.status}: not a live warning
        </span>
      )}
      {alert.review_pending ? (
        <span className="bg-warning-soft text-warning-soft-foreground rounded-full px-2 py-0.5 font-semibold">
          Self-approved — review pending
        </span>
      ) : null}
      {alert.import_source ? (
        <span className="bg-warning-soft text-warning-soft-foreground rounded-full px-2 py-0.5 font-semibold">
          Imported ({alert.import_source})
        </span>
      ) : null}
      {alert.schema_conformant ? null : (
        <span className="bg-destructive/10 text-destructive rounded-full px-2 py-0.5 font-semibold">
          Does not follow CAP 1.2
        </span>
      )}
    </span>
  );
}
