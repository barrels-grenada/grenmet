"use client";

import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@barrelsgd/ui/components/ui/tabs";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useState } from "react";
import type { QcState } from "./eregister-qc";
import { QcBadge } from "./eregister-qc";
import { CodedReport, GRID_CELL, HEAD_ROW, SectionCard } from "./eregister-ui";

export interface ReportRow {
  id: string;
  message: string;
  observed: string;
  state?: QcState;
}

export type ReportKind = "SYNOP" | "METAR" | "SPECI";

const KINDS: readonly ReportKind[] = ["SYNOP", "METAR", "SPECI"];

/** Only "ready" rows are real records; every other state shows a status line. */
export type LiveState = "loading" | "ready" | "unavailable" | "forbidden";

export interface ReportList {
  rows: readonly ReportRow[];
  state: LiveState;
}

export function latestEntry<T extends { state?: QcState }>(
  rows: readonly T[]
): T | undefined {
  return rows.find(
    ({ state }) => state !== "rejected" && state !== "superseded"
  );
}

function ReportPanel({ kind, rows, state }: ReportList & { kind: ReportKind }) {
  const [showAll, setShowAll] = useState(false);
  const latest = latestEntry(rows);

  if (state === "loading") {
    return (
      <p className="text-muted-foreground px-4 py-3 text-sm" role="status">
        Loading {kind} reports…
      </p>
    );
  }

  if (state === "unavailable") {
    return (
      <p className="px-4 py-3 text-sm" role="alert">
        {kind} reports are unavailable. The register service did not respond.
      </p>
    );
  }

  if (state === "forbidden") {
    return (
      <p className="text-muted-foreground px-4 py-3 text-sm" role="status">
        {kind} reports are shown to register staff only.
      </p>
    );
  }

  if (rows.length === 0) {
    return (
      <p className="text-muted-foreground px-4 py-3 text-sm" role="status">
        No {kind} reports recorded.
      </p>
    );
  }

  return (
    <div className="space-y-3 px-4 py-3">
      {latest ? (
        <>
          <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
            <span>Latest · {latest.observed} UTC</span>
            {latest.state ? (
              <QcBadge state={latest.state} />
            ) : (
              <Badge variant="secondary">Recorded</Badge>
            )}
          </div>
          <code className="bg-muted block rounded-lg px-3 py-2.5 font-mono text-sm wrap-break-word whitespace-pre-wrap tabular-nums">
            <CodedReport text={latest.message} />
          </code>
        </>
      ) : (
        <p className="text-muted-foreground text-sm" role="status">
          No current {kind} report.
        </p>
      )}
      {(!latest || rows.length > 1) && (
        <Button
          aria-expanded={showAll}
          onClick={() => setShowAll((current) => !current)}
          size="sm"
          variant="outline"
        >
          {showAll ? "Hide history" : `View all (${rows.length})`}
        </Button>
      )}
      {showAll && (
        <div className="overflow-hidden rounded-lg border">
          <Table aria-label={`${kind} history`}>
            <TableHeader>
              <TableRow className={HEAD_ROW}>
                <TableHead className={cn(GRID_CELL, "px-3.5")}>
                  Observed (UTC)
                </TableHead>
                <TableHead className="px-3.5">{kind} message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell
                    className={cn(
                      GRID_CELL,
                      "min-w-24 px-3.5 font-medium whitespace-normal tabular-nums"
                    )}
                  >
                    {row.observed}{" "}
                    {row.state ? <QcBadge state={row.state} /> : null}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-muted-foreground min-w-44 px-3.5 font-mono text-xs wrap-break-word whitespace-pre-wrap tabular-nums",
                      row.state === "superseded" && "line-through"
                    )}
                  >
                    <CodedReport text={row.message} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

export function LatestReports({
  reports,
}: {
  reports: Record<ReportKind, ReportList>;
}) {
  return (
    <SectionCard title="Latest Reports">
      <Tabs defaultValue="SYNOP">
        <TabsList className="mx-4 mt-3">
          {KINDS.map((kind) => (
            <TabsTrigger key={kind} value={kind}>
              {kind}
            </TabsTrigger>
          ))}
        </TabsList>
        {KINDS.map((kind) => (
          <TabsContent key={kind} value={kind}>
            <ReportPanel kind={kind} {...reports[kind]} />
          </TabsContent>
        ))}
      </Tabs>
    </SectionCard>
  );
}
