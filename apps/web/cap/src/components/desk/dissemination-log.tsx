import type { CapDisseminationLogPublic } from "@barrelsgd/api-client";
import { grenadaTime } from "@/components/desk/desk-panels";
import { DisseminationForm } from "@/components/desk/dissemination-form";
import { OfficesToTell } from "@/components/desk/offices-to-tell";
import { STAFF_ACTOR_LABEL } from "@/lib/desk/audit-labels";
import { DISSEMINATION_CHANNEL_LABELS } from "@/lib/desk/dissemination";
import { officeStatuses } from "@/lib/desk/offices-to-tell";

export interface DisseminationLogProps {
  alertId: string;
  /** `cap.settings.manage`: link to the list of offices. */
  canManageOffices: boolean;
  /** `cap.dissemination.record`: show the form under the entries. */
  canRecord: boolean;
  /** Entries in the API's order, and the offices to tell. `null` when the log could not be read. */
  log: Pick<CapDisseminationLogPublic, "entries" | "offices_to_tell"> | null;
}

/**
 * Who was told about a published warning, by hand: calls, radio messages and
 * other contacts. The automatic channels are in the delivery panel. The form
 * sits under the entries, and it still shows when the log could not be read.
 */
export function DisseminationLog({
  alertId,
  canManageOffices,
  canRecord,
  log,
}: DisseminationLogProps) {
  // Without the entries nobody can say which offices are left, so no list.
  const statuses = log?.offices_to_tell
    ? officeStatuses(log.offices_to_tell, log.entries)
    : null;
  const entries = log ? log.entries : null;
  return (
    <section
      aria-labelledby="alert-dissemination-heading"
      className="bg-card space-y-3 rounded-xl border p-4"
    >
      <h2 className="font-semibold" id="alert-dissemination-heading">
        Who was told
      </h2>
      <p className="text-body-sm text-muted-foreground">
        Calls, radio messages and other contacts that staff recorded by hand.
        Automatic channels are under Delivery by channel.
      </p>
      {entries === null ? (
        <p className="text-body-sm text-muted-foreground" role="status">
          The log could not be loaded. This does not mean that nobody was told.
        </p>
      ) : null}
      {entries !== null && entries.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">
          Nothing is recorded yet.
        </p>
      ) : null}
      {entries !== null && entries.length > 0 ? (
        <ol className="space-y-3">
          {entries.map((entry) => (
            // The label is neutral when the API knows no name. A log line is
            // always written by a signed-in person: never "System".
            <li
              className="border-border min-w-0 space-y-1 border-t pt-3 first:border-t-0 first:pt-0"
              key={entry.id}
            >
              <p className="font-semibold [overflow-wrap:anywhere]">
                {DISSEMINATION_CHANNEL_LABELS[entry.channel]}
                {entry.recipient ? ` · ${entry.recipient}` : ""}
              </p>
              <p className="text-body-sm [overflow-wrap:anywhere]">
                {grenadaTime(entry.disseminated_at)} · Recorded by:{" "}
                {entry.recorded_by_name ?? STAFF_ACTOR_LABEL}
              </p>
              {entry.note ? (
                <p className="text-body-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                  {entry.note}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {log && !statuses ? (
        <p className="text-body-sm text-muted-foreground">
          The warning service does not send the list of offices to tell yet, so
          this page cannot show who is left. You can still record who was told.
        </p>
      ) : null}
      {canRecord ? (
        <div className="border-border border-t pt-4">
          <DisseminationForm
            alertId={alertId}
            canManageOffices={canManageOffices}
            offices={statuses}
          />
        </div>
      ) : null}
      {statuses && !canRecord ? (
        <div className="border-border border-t pt-4">
          <OfficesToTell canManage={canManageOffices} offices={statuses} />
        </div>
      ) : null}
    </section>
  );
}
