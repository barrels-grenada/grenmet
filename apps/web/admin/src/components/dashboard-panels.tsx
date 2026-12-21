import { PageSection } from "@barrelsgd/admin-kit/components/page-section";
import { StatTile } from "@barrelsgd/admin-kit/components/stat-tile";
import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import {
  Activity,
  Building2,
  CircleCheck,
  Database,
  ScrollText,
  Server,
  Store,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type {
  AuditLine,
  BillingSummary,
  Decision,
  StatusTileData,
} from "@/lib/dashboard";
import type { DecisionsData, Section } from "@/lib/dashboard-data";

const TILE_ICON: Record<string, React.ReactNode> = {
  "api-liveness": <Server />,
  "api-readiness": <Database />,
  worker: <Activity />,
};

/** Shown instead of data when a read failed, so a gap never reads as "all clear". */
function Unavailable({ what }: { what: string }) {
  return (
    <p className="text-sm" role="alert">
      {what} could not be read just now. Reload the page to try again.
    </p>
  );
}

export function StatusTiles({ tiles }: { tiles: readonly StatusTileData[] }) {
  return (
    <section
      aria-label="System status"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4 xl:grid-cols-3"
    >
      {tiles.map((tile) => (
        <StatTile
          icon={TILE_ICON[tile.id]}
          key={tile.id}
          label={tile.label}
          status={tile.status}
          statusTone={tile.attention ? "attention" : "neutral"}
          value={tile.value}
        />
      ))}
    </section>
  );
}

function DecisionRow({ decision }: { decision: Decision }) {
  const Icon = decision.kind === "Bookings listing" ? Store : Building2;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
      <Icon
        aria-hidden="true"
        className="text-muted-foreground size-5 shrink-0"
      />
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-sm font-medium">{decision.title}</p>
        <p className="text-muted-foreground truncate text-xs">
          {decision.kind} · {decision.detail}
        </p>
      </div>
      <Link
        aria-label={`Review ${decision.title}`}
        className={buttonVariants({ size: "sm", variant: "outline" })}
        href={decision.href as Route}
      >
        Review
      </Link>
    </li>
  );
}

export function DecisionsPanel({
  section,
}: {
  section: Exclude<Section<DecisionsData>, { kind: "hidden" }>;
}) {
  if (section.kind === "unavailable") {
    return (
      <PageSection title="Needs a decision">
        <Unavailable what="The list of decisions" />
      </PageSection>
    );
  }
  const { exact, failed, items, total } = section.value;
  return (
    <PageSection
      description={total > 0 ? "Oldest first" : undefined}
      empty={{
        icon: <CircleCheck />,
        title: "Nothing is waiting for a decision.",
      }}
      isEmpty={items.length === 0 && failed === 0}
      title="Needs a decision"
    >
      <ul className="divide-y">
        {items.map((decision) => (
          <DecisionRow decision={decision} key={decision.id} />
        ))}
      </ul>
      {total > items.length ? (
        <p className="text-muted-foreground pt-2 text-xs">
          Showing {items.length} of {exact ? "" : "up to "}
          {total} waiting. The rest are in their own queues.
        </p>
      ) : null}
      {failed > 0 ? (
        <p className="pt-2 text-sm" role="alert">
          Part of this list could not be read just now, so it may be missing
          entries. Reload the page to try again.
        </p>
      ) : null}
    </PageSection>
  );
}

export function AuditPanel({
  section,
}: {
  section: Exclude<Section<AuditLine[]>, { kind: "hidden" }>;
}) {
  return (
    <PageSection
      actions={
        <Link
          className="text-primary text-sm font-medium underline underline-offset-4"
          href="/audit"
        >
          Open the audit log
        </Link>
      }
      description="Last hour"
      empty={{
        icon: <ScrollText />,
        title: "Nothing was recorded in the last hour.",
      }}
      isEmpty={section.kind === "ready" && section.value.length === 0}
      title="Audit"
    >
      {section.kind === "unavailable" ? (
        <Unavailable what="The audit log" />
      ) : (
        <ol className="space-y-3 text-sm">
          {section.value.map((line) => (
            <li className="flex gap-3" key={line.id}>
              <span className="text-muted-foreground font-mono text-xs tabular-nums">
                {line.time}
              </span>
              <span className="min-w-0 break-words">{line.text}</span>
            </li>
          ))}
        </ol>
      )}
    </PageSection>
  );
}

export function BillingPanel({
  section,
}: {
  section: Exclude<Section<BillingSummary>, { kind: "hidden" }>;
}) {
  return (
    <PageSection
      actions={
        <Link
          className="text-primary text-sm font-medium underline underline-offset-4"
          href="/receivables"
        >
          Open receivables
        </Link>
      }
      description={
        section.kind === "ready"
          ? `Open invoices as of ${section.value.asOf}`
          : undefined
      }
      title="Billing"
    >
      {section.kind === "unavailable" ? (
        <Unavailable what="Billing" />
      ) : (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <dt className="text-muted-foreground text-xs">Outstanding</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {section.value.outstanding}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">Overdue</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {section.value.overdue}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">Overdue invoices</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {section.value.overdueInvoices}
            </dd>
          </div>
        </dl>
      )}
    </PageSection>
  );
}
