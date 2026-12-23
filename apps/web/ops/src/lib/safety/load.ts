import "server-only";

import type {
  CaseDetail,
  CasePublic,
  CaseRiskGridPublic,
  CaseStatus,
  ContributingFactorPublic,
  IncidentDetail,
  MyMembershipPublic,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { loadFailure, membershipFor } from "@/lib/actions";
import { getIncident, OpsApiError } from "@/lib/api";
import type { SafetyScope } from "@/lib/safety/api";
import {
  getCase,
  getRiskGrid,
  listCases,
  listFactors,
  listPeople,
} from "@/lib/safety/api";
import type { Programme } from "@/lib/safety/programmes";
import { builtProgrammes, programmeAt } from "@/lib/safety/programmes";
import type { OpenIssue, Rights } from "@/lib/safety/work";

/** Detail reads at once; more would only queue behind each other. */
const AT_ONCE = 6;
/**
 * The list has neither risk nor deadlines, so each open issue is read on its
 * own. This many at most; the page says when there are more.
 */
export const DETAIL_LIMIT = 100;
/** In the order they are read: where a late action or a decision can wait comes first. */
const OPEN_STATUSES: readonly CaseStatus[] = [
  "actions",
  "monitoring",
  "investigating",
  "assessing",
  "reported",
];
/** The most FastAPI gives at once. */
const SUMMARIES = 1000;
export const PAGE_SIZE = 25;
const NOT_SWITCHED_ON = "This organisation is not entitled to this app";

export type Refused =
  | { kind: "module-off" }
  | { kind: "no-access" }
  | { kind: "not-found" }
  | { kind: "signed-out" }
  | { kind: "unavailable" };

function refused(error: unknown): Refused {
  if (
    error instanceof OpsApiError &&
    error.status === 403 &&
    error.detail === NOT_SWITCHED_ON
  ) {
    return { kind: "module-off" };
  }
  return loadFailure(error);
}

function rightsOf(membership: MyMembershipPublic): Rights {
  return ["owner", "admin"].includes(membership.role) ? "all" : "unknown";
}

async function inBatches<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return results;
}

/**
 * The built programmes this person may read in the organisation. Reading the
 * grid is the cheapest question that FastAPI answers with the entitlement and
 * the read key together. A failed answer throws: it is not a "no".
 */
async function readable(
  scope: Omit<SafetyScope, "programme">
): Promise<{ programmes: Programme[]; why?: Refused }> {
  const answers = await Promise.all(
    builtProgrammes().map(async (programme) => {
      try {
        await getRiskGrid({ ...scope, programme: programme.path });
        return { programme };
      } catch (error) {
        const why = refused(error);
        if (why.kind === "unavailable" || why.kind === "signed-out")
          throw error;
        return { why };
      }
    })
  );
  return {
    programmes: answers.flatMap((a) => (a.programme ? [a.programme] : [])),
    why: answers.find((a) => a.why)?.why,
  };
}

/** Whether to show Safety in the menu. No answer means no menu item, never an error. */
export const hasSafety = cache(
  async (accessToken: string, slug: string): Promise<boolean> => {
    try {
      const membership = await membershipFor(accessToken, slug);
      if (!membership) return false;
      const { programmes } = await readable({
        accessToken,
        organisationId: membership.organisation.id,
      });
      return programmes.length > 0;
    } catch {
      return false;
    }
  }
);

export interface SafetyOverview {
  /** Open issues that exist beyond the ones whose detail was read. */
  beyond: number;
  issues: OpenIssue[];
  kind: "ok";
  /** The user id of the person reading. */
  me: string;
  organisationName: string;
  programme: Programme;
  programmes: Programme[];
  rights: Rights;
  /** Issues whose detail could not be read: their risk and deadlines are unknown. */
  unread: number;
}

/** Every issue at one step, also beyond the first page. */
async function allAt(
  scope: SafetyScope,
  status: CaseStatus
): Promise<CasePublic[]> {
  const first = await listCases(scope, { size: SUMMARIES, status });
  const others = await inBatches(
    Array.from({ length: Math.max(0, first.total_pages - 1) }, (_, i) => i + 2),
    (page) => listCases(scope, { page, size: SUMMARIES, status })
  );
  return [first, ...others].flatMap((p) => p.data);
}

/** Every open issue of a programme, with risk, actions and investigation. */
export async function loadSafety(
  { accessToken, userId }: { accessToken: string; userId: string },
  slug: string,
  wanted?: string
): Promise<Refused | SafetyOverview> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const org = { accessToken, organisationId: membership.organisation.id };
    const { programmes, why } = await readable(org);
    const programme =
      programmes.find((p) => p.path === wanted) ?? programmes[0];
    if (!programme) return why ?? { kind: "no-access" };
    const scope = { ...org, programme: programme.path };
    const steps = await Promise.all(
      OPEN_STATUSES.map((status) => allAt(scope, status))
    );
    const open = steps.flat();
    const issues = await inBatches(
      open.slice(0, DETAIL_LIMIT),
      async (issue): Promise<OpenIssue> => {
        try {
          const detail = await getCase(scope, issue.id);
          return { detail, issue: detail };
        } catch (error) {
          if (error instanceof OpsApiError && error.status === 401) throw error;
          return { detail: null, issue };
        }
      }
    );
    const rest = open
      .slice(DETAIL_LIMIT)
      .map((issue): OpenIssue => ({ detail: null, issue }));
    return {
      beyond: rest.length,
      issues: [...issues, ...rest].filter((i) => i.issue.status !== "closed"),
      kind: "ok",
      me: userId,
      organisationName: membership.organisation.name,
      programme,
      programmes,
      rights: rightsOf(membership),
      unread: issues.filter((i) => !i.detail).length,
    };
  } catch (error) {
    return refused(error);
  }
}

/** One page of closed issues, newest first. */
export async function loadClosed(
  accessToken: string,
  slug: string,
  wanted: string | undefined,
  page: number
) {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" } as const;
    const org = { accessToken, organisationId: membership.organisation.id };
    const { programmes, why } = await readable(org);
    const programme =
      programmes.find((p) => p.path === wanted) ?? programmes[0];
    if (!programme) return why ?? ({ kind: "no-access" } as const);
    const closed = await listCases(
      { ...org, programme: programme.path },
      { page, size: PAGE_SIZE, status: "closed" }
    );
    return {
      closed,
      kind: "ok",
      organisationName: membership.organisation.name,
      programme,
      programmes,
    } as const;
  } catch (error) {
    return refused(error);
  }
}

export interface Person {
  id: string;
  name: string;
}

export interface IssuePage {
  factors: ContributingFactorPublic[];
  grid: CaseRiskGridPublic;
  issue: CaseDetail;
  kind: "ok";
  organisationName: string;
  /** Who can be made responsible; `all` is false when only the known people are listed. */
  people: { all: boolean; list: Person[] };
  programme: Programme;
  rights: Rights;
}

function knownPeople(
  issue: CaseDetail,
  me: { name: string; userId: string }
): Person[] {
  const found = new Map<string, string>([[me.userId, me.name]]);
  const add = (id: string, name: string | null) => {
    if (name && !found.has(id)) found.set(id, name);
  };
  add(issue.reported_by, issue.reported_by_name);
  for (const a of issue.actions) add(a.owner_user_id, a.owner_name);
  return [...found].map(([id, name]) => ({ id, name }));
}

/** One issue with everything its forms offer. */
export async function loadIssue(
  me: { accessToken: string; name: string; userId: string },
  slug: string,
  target: { id: string; programme: string }
): Promise<IssuePage | Refused> {
  try {
    const programme = programmeAt(target.programme);
    const membership = await membershipFor(me.accessToken, slug);
    if (!(membership && programme)) return { kind: "not-found" };
    const scope = {
      accessToken: me.accessToken,
      organisationId: membership.organisation.id,
      programme: programme.path,
    };
    const rights = rightsOf(membership);
    const [issue, grid, everyone] = await Promise.all([
      getCase(scope, target.id),
      getRiskGrid(scope),
      rights === "all" ? listPeople(scope).catch(() => null) : null,
    ]);
    const writing =
      issue.status === "investigating" &&
      (issue.investigation?.status ?? "draft") === "draft";
    return {
      factors: writing ? await listFactors(scope) : [],
      grid,
      issue,
      kind: "ok",
      organisationName: membership.organisation.name,
      people: {
        all: everyone !== null,
        list: everyone ?? knownPeople(issue, me),
      },
      programme,
      rights,
    };
  } catch (error) {
    return refused(error);
  }
}

export type SourceIncident =
  | { incident: IncidentDetail; kind: "ok" }
  | { kind: "unreadable" }
  | null;

/** What the new issue form needs: the programmes, and the incident it comes from. */
export async function loadNewIssue(
  accessToken: string,
  slug: string,
  incidentId?: string
) {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" } as const;
    const org = { accessToken, organisationId: membership.organisation.id };
    const { programmes, why } = await readable(org);
    if (programmes.length === 0) return why ?? ({ kind: "no-access" } as const);
    let source: SourceIncident = null;
    if (incidentId) {
      source = await getIncident(
        accessToken,
        org.organisationId,
        incidentId
      ).then(
        (incident) => ({ incident, kind: "ok" as const }),
        () => ({ kind: "unreadable" as const })
      );
    }
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      programmes,
      source,
    } as const;
  } catch (error) {
    return refused(error);
  }
}

export interface IncidentIssues {
  /** True when the read failed: "none" would be a guess. */
  failed: boolean;
  issues: (Pick<CasePublic, "id" | "reference" | "status" | "title"> & {
    programme: string;
  })[];
  /** True when older issues exist that were not looked at. */
  more: boolean;
}

/**
 * The safety issues raised from an incident; null when the person has no
 * Safety. The API cannot search by source, so only the newest 100 are checked.
 */
export async function loadIssuesOfIncident(
  accessToken: string,
  slug: string,
  incidentId: string
): Promise<IncidentIssues | null> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return null;
    const org = { accessToken, organisationId: membership.organisation.id };
    const { programmes } = await readable(org);
    if (programmes.length === 0) return null;
    const pages = await Promise.all(
      programmes.map(async ({ path }) => ({
        page: await listCases({ ...org, programme: path }, { size: 100 }),
        path,
      }))
    );
    return {
      failed: false,
      issues: pages.flatMap(({ page, path }) =>
        page.data
          .filter(
            (c) =>
              c.source?.kind === "incidents.incident" &&
              c.source.id === incidentId
          )
          .map(({ id, reference, status, title }) => ({
            id,
            programme: path,
            reference,
            status,
            title,
          }))
      ),
      more: pages.some(({ page }) => page.count > page.data.length),
    };
  } catch {
    return { failed: true, issues: [], more: false };
  }
}
