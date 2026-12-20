import type { Metadata } from "next";
import {
  DeskForbidden,
  DeskRefused,
  DeskUnavailable,
  grenadaTime,
} from "@/components/desk/desk-panels";
import { WebhookManager } from "@/components/desk/webhook-manager";
import { getIntegrations } from "@/lib/desk/api";
import { requireDeskGate } from "@/lib/desk/gate";
import type { IntegrationRecord } from "@/lib/desk/integrations";
import {
  fieldValue,
  groupRecords,
  INTEGRATION_GROUPS,
  webhookRows,
} from "@/lib/desk/integrations";
import { reportError } from "@/lib/report-error";

export const metadata: Metadata = { title: "Integrations" };
export const dynamic = "force-dynamic";

/**
 * Publishing channels. Webhooks can be added, changed and disabled here; the
 * other channels are read-only status. A configured row or a queued job does not
 * prove that anyone received a warning, and the page says so.
 */
export default async function IntegrationsPage() {
  const gate = await requireDeskGate("/desk/integrations");
  if (gate.status === "refused") return <DeskRefused email={gate.email} />;
  if (!gate.permissions.integrationsRead) {
    return (
      <DeskForbidden
        permission="cap.integrations.read"
        what="CAP integrations"
      />
    );
  }
  let response: Awaited<ReturnType<typeof getIntegrations>>;
  try {
    response = await getIntegrations(gate.accessToken);
  } catch (error) {
    reportError(error, "cap-desk-integrations");
    return <DeskUnavailable what="CAP integrations" />;
  }
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">CAP integrations</h1>
      <p className="text-body-sm text-muted-foreground">
        Other channels are read-only. Configuration and queued jobs are not
        proof that a warning was delivered to anyone. &ldquo;Not
        configured&rdquo; means nothing is set up for that channel yet.
      </p>
      {INTEGRATION_GROUPS.map((group) => {
        const records = groupRecords(response, group.key);
        if (group.key === "webhooks") {
          return (
            <section className="space-y-3" key={group.key}>
              <h2 className="text-lg font-semibold">
                {group.title}{" "}
                <span className="text-muted-foreground font-normal">
                  ({records.length})
                </span>
              </h2>
              {gate.permissions.webhooksManage ? (
                <WebhookManager webhooks={webhookRows(records)} />
              ) : (
                <ul className="text-body-sm space-y-1">
                  {webhookRows(records).map((row) => (
                    <li key={row.id}>{row.name}</li>
                  ))}
                </ul>
              )}
            </section>
          );
        }
        return (
          <section className="space-y-3" key={group.key}>
            <h2 className="text-lg font-semibold">
              {group.title}{" "}
              <span className="text-muted-foreground font-normal">
                ({records.length})
              </span>
            </h2>
            {records.length === 0 ? (
              <p className="text-body-sm text-muted-foreground">
                {group.empty}
              </p>
            ) : (
              records.map((record, index) => (
                <IntegrationCard
                  fields={group.fields}
                  key={recordKey(record, group.key, index)}
                  record={record}
                />
              ))
            )}
          </section>
        );
      })}
    </div>
  );
}

function IntegrationCard({
  fields,
  record,
}: {
  fields: readonly string[];
  record: IntegrationRecord;
}) {
  return (
    <dl className="bg-card grid gap-2 rounded-lg border p-4 sm:grid-cols-2">
      {fields.map((field) => (
        <div key={field}>
          <dt className="text-body-sm text-muted-foreground">
            {field.replaceAll("_", " ")}
          </dt>
          <dd className="break-words">
            {field === "created_at"
              ? grenadaTime(String(record[field] ?? ""))
              : fieldValue(record, field)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function recordKey(record: IntegrationRecord, group: string, index: number) {
  const id = record.id;
  return typeof id === "string" ? id : `${group}-${index}`;
}
