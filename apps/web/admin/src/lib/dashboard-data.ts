import "server-only";

import { listAuditEntriesSince } from "@/lib/audit-api";
import { getAuthConfig } from "@/lib/auth-config";
import { getReceivables } from "@/lib/billing-api";
import { listListingReviews } from "@/lib/bookings-listing-api";
import type { ConsoleHolder } from "@/lib/console-access";
import { accessForPath, canOpen, HEALTH_KEY } from "@/lib/console-access";
import type {
  AuditLine,
  BillingSummary,
  Decision,
  StatusTileData,
} from "@/lib/dashboard";
import {
  auditLine,
  billingSummary,
  flaggedListingDecisions,
  mergeDecisions,
  pendingListingDecisions,
  statusTile,
  verificationDecisions,
} from "@/lib/dashboard";
import { listVerificationCases } from "@/lib/moderation-api";
import { reportError } from "@/lib/report-error";
import { mapLiveness, mapReadiness, probeApi, workerCard } from "@/lib/status";

/**
 * What the overview shows, read on the server with the person's own token.
 * Every read runs only when the person holds its key (the API re-checks it),
 * and a read that fails becomes an "unavailable" section, never an empty one
 * that reads as "all clear".
 */
export type Section<T> =
  | { kind: "hidden" }
  | { kind: "unavailable" }
  | { kind: "ready"; value: T };

const HIDDEN = { kind: "hidden" } as const;
const AUDIT_WINDOW_MS = 3_600_000;
const AUDIT_LIMIT = 10;
export const DECISIONS_SHOWN = 8;

export interface DecisionsData {
  /**
   * How many are waiting in all, which can exceed what is listed. The queues
   * are counted separately, so a business in two of them beyond the first page
   * is counted twice: `exact` is false then and the page says "up to".
   */
  exact: boolean;
  /** Sources that could not be read (their rows are missing from the list). */
  failed: number;
  items: Decision[];
  total: number;
}

export interface Dashboard {
  audit: Section<AuditLine[]>;
  billing: Section<BillingSummary>;
  decisions: Section<DecisionsData>;
  status: Section<StatusTileData[]>;
}

function apiUrl(path: string): string {
  const { authApiBaseUrl, authApiPrefix } = getAuthConfig();
  return `${authApiBaseUrl}${authApiPrefix}${path}`;
}

async function guarded<T>(
  area: string,
  read: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    reportError(error, area);
    return { ok: false };
  }
}

async function loadStatus(): Promise<Section<StatusTileData[]>> {
  const [liveness, readiness] = await Promise.all([
    probeApi(apiUrl("/utils/health-check/")),
    probeApi(apiUrl("/utils/ready/")),
  ]);
  return {
    kind: "ready",
    value: [mapLiveness(liveness), mapReadiness(readiness), workerCard()].map(
      statusTile
    ),
  };
}

interface Source {
  read: () => Promise<{ items: Decision[]; total: number }>;
}

function decisionSources(
  holder: ConsoleHolder & { accessToken: string },
  now: Date
): Source[] {
  const token = holder.accessToken;
  const sources: Source[] = [];
  if (canOpen(holder, accessForPath("/moderation"))) {
    sources.push({
      read: async () => {
        const page = await listVerificationCases(token, "pending", 1);
        return {
          items: verificationDecisions(page.data, now),
          total: page.count,
        };
      },
    });
  }
  if (canOpen(holder, accessForPath("/bookings/listings"))) {
    sources.push(
      {
        read: async () => {
          const page = await listListingReviews(token, "pending", 1);
          return {
            items: pendingListingDecisions(page.data),
            total: page.count,
          };
        },
      },
      {
        read: async () => {
          const page = await listListingReviews(token, "flagged", 1);
          return {
            items: flaggedListingDecisions(page.data, now),
            total: page.count,
          };
        },
      }
    );
  }
  return sources;
}

async function loadDecisions(
  holder: ConsoleHolder & { accessToken: string },
  now: Date
): Promise<Section<DecisionsData>> {
  const sources = decisionSources(holder, now);
  if (sources.length === 0) return HIDDEN;
  const results = await Promise.all(
    sources.map((source) => guarded("overview-decisions", source.read))
  );
  const read = results.flatMap((result) => (result.ok ? [result.value] : []));
  const failed = results.length - read.length;
  if (read.length === 0) return { kind: "unavailable" };
  const fetched = read.flatMap((part) => part.items);
  const merged = mergeDecisions(read.map((part) => part.items));
  // Rows seen in two queues are one decision: take the repeats off the total.
  const repeats = fetched.length - merged.length;
  const hasListings = canOpen(holder, accessForPath("/bookings/listings"));
  return {
    kind: "ready",
    value: {
      failed,
      exact: !hasListings,
      total: read.reduce((sum, part) => sum + part.total, 0) - repeats,
      items: merged.slice(0, DECISIONS_SHOWN),
    },
  };
}

async function loadAudit(
  token: string,
  now: Date
): Promise<Section<AuditLine[]>> {
  const result = await guarded("overview-audit", () =>
    listAuditEntriesSince(
      token,
      new Date(now.getTime() - AUDIT_WINDOW_MS),
      AUDIT_LIMIT
    )
  );
  return result.ok
    ? { kind: "ready", value: result.value.data.map(auditLine) }
    : { kind: "unavailable" };
}

async function loadBilling(token: string): Promise<Section<BillingSummary>> {
  const result = await guarded("overview-billing", () =>
    getReceivables(token, 1)
  );
  return result.ok
    ? { kind: "ready", value: billingSummary(result.value) }
    : { kind: "unavailable" };
}

export async function loadDashboard(
  holder: ConsoleHolder & { accessToken: string },
  now: Date = new Date()
): Promise<Dashboard> {
  const [status, decisions, audit, billing] = await Promise.all([
    canOpen(holder, HEALTH_KEY) ? loadStatus() : HIDDEN,
    loadDecisions(holder, now),
    canOpen(holder, accessForPath("/audit"))
      ? loadAudit(holder.accessToken, now)
      : HIDDEN,
    canOpen(holder, accessForPath("/receivables"))
      ? loadBilling(holder.accessToken)
      : HIDDEN,
  ]);
  return { status, decisions, audit, billing };
}
