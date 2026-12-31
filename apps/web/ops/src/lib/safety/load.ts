import "server-only";

import type {
  CaseDetail,
  CasePage,
  CasePublic,
  CaseRiskGridPublic,
  CaseStatus,
  CaseWorkPublic,
  ContributingFactorPublic,
  IncidentDetail,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { loadFailure, membershipFor } from "@/lib/actions";
import { getIncident, OpsApiError } from "@/lib/api";
import { fieldMenu } from "@/lib/field-menu";
import type { SafetyScope } from "@/lib/safety/api";
import {
  getAccess,
  getCase,
  getRiskGrid,
  getWork,
  listCases,
  listFactors,
  listMembers,
} from "@/lib/safety/api";
import type { Programme } from "@/lib/safety/programmes";
import { builtProgrammes, programmeAt } from "@/lib/safety/programmes";
import type { Level, Rights } from "@/lib/safety/work";
import { rightsFrom } from "@/lib/safety/work";

const PAGE_SIZE = 25;
const NOT_SWITCHED_ON = "This organisation is not entitled to this app";
const INCIDENT = "incidents.incident";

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

/** A read the page can do without. A session that ended is never only a gap. */
async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof OpsApiError && error.status === 401) throw error;
    return null;
  }
}

interface Readable {
  programme: Programme;
  rights: Rights;
}

/**
 * The built programmes this person may read in the organisation, with their
 * rights. A failed answer throws: it is not a "no". Asked once for each page.
 */
const readable = cache(
  async (
    accessToken: string,
    organisationId: string
  ): Promise<{ found: Readable[]; why?: Refused }> => {
    const answers = await Promise.all(
      builtProgrammes().map(async (programme) => {
        try {
          const access = await getAccess({
            accessToken,
            organisationId,
            programme: programme.path,
          });
          const rights = rightsFrom(programme.path, access.permission_keys);
          return { found: { programme, rights } };
        } catch (error) {
          const why = refused(error);
          if (why.kind === "unavailable" || why.kind === "signed-out")
            throw error;
          return { why };
        }
      })
    );
    return {
      found: answers.flatMap((a) => (a.found ? [a.found] : [])),
      why: answers.find((a) => a.why)?.why,
    };
  }
);

interface Opened {
  kind: "ok";
  organisationName: string;
  readable: Readable[];
  rights: Rights;
  scope: SafetyScope;
  /** The programme asked for, or the first the person may read. */
  used: Programme;
}

async function open(
  accessToken: string,
  slug: string,
  wanted?: string
): Promise<Opened | Refused> {
  const membership = await membershipFor(accessToken, slug);
  if (!membership) return { kind: "not-found" };
  const organisationId = membership.organisation.id;
  const { found, why } = await readable(accessToken, organisationId);
  const used = found.find((r) => r.programme.path === wanted) ?? found[0];
  if (!used) return why ?? { kind: "no-access" };
  return {
    kind: "ok",
    organisationName: membership.organisation.name,
    readable: found,
    rights: used.rights,
    scope: { accessToken, organisationId, programme: used.programme.path },
    used: used.programme,
  };
}

/** Whether to show Safety in the menu. No answer means no menu item, never an error. */
export const hasSafety = cache(
  async (accessToken: string, slug: string): Promise<boolean> => {
    // Asked together, so that the menu does not wait for one after the other.
    fieldMenu(slug);
    try {
      return (await open(accessToken, slug)).kind === "ok";
    } catch {
      return false;
    }
  }
);

export interface ListFilter {
  level?: Level;
  page: number;
  programme?: string;
  status?: CaseStatus;
}

export interface IssueList {
  kind: "ok";
  list: CasePage;
  organisationName: string;
  programme: Programme;
  programmes: Programme[];
  rights: Rights;
  /** What waits for the person; null when it could not be read. */
  work: CaseWorkPublic | null;
}

/** One page of issues: open ones the most urgent first, closed ones the newest first. */
export async function loadIssues(
  accessToken: string,
  slug: string,
  filter: ListFilter
): Promise<IssueList | Refused> {
  try {
    const opened = await open(accessToken, slug, filter.programme);
    if (opened.kind !== "ok") return opened;
    const { scope } = opened;
    const closed = filter.status === "closed";
    const read = (page: number) =>
      listCases(scope, {
        page,
        size: PAGE_SIZE,
        status: filter.status,
        ...(closed
          ? {}
          : { openOnly: true, order: "urgent" as const, risk: filter.level }),
      });
    const [asked, work] = await Promise.all([
      read(filter.page),
      closed ? null : orNull(getWork(scope)),
    ]);
    // Issues close while somebody turns the pages: show the last page, not none.
    const beyond = asked.data.length === 0 && asked.count > 0;
    return {
      kind: "ok",
      list: beyond ? await read(asked.total_pages) : asked,
      organisationName: opened.organisationName,
      programme: opened.used,
      programmes: opened.readable.map((r) => r.programme),
      rights: opened.rights,
      work,
    };
  } catch (error) {
    return refused(error);
  }
}

/** What waits for the person, for the Now page. */
export async function loadWork(accessToken: string, slug: string) {
  try {
    const opened = await open(accessToken, slug);
    if (opened.kind !== "ok") return opened;
    return {
      kind: "ok",
      programme: opened.used,
      work: await getWork(opened.scope),
    } as const;
  } catch (error) {
    return refused(error);
  }
}

export interface Person {
  id: string;
  name: string;
}

/** Who can be made responsible for an action. */
export interface People {
  /** Who is missing: nobody, all but those named in the issue, or those after the first page. */
  gap: "more" | "none" | "unread";
  list: Person[];
  /** Members left out, because without a name nobody can tell them apart. */
  nameless: number;
}

export interface IssuePage {
  factors: ContributingFactorPublic[];
  grid: CaseRiskGridPublic;
  issue: CaseDetail;
  kind: "ok";
  organisationName: string;
  people: People;
  programme: Programme;
  rights: Rights;
}

interface Me {
  accessToken: string;
  name: string;
  userId: string;
}

function namedIn(issue: CaseDetail, me: Me): Person[] {
  const found = new Map([[me.userId, me.name]]);
  const add = (id: string, name: string | null) => {
    if (name && !found.has(id)) found.set(id, name);
  };
  add(issue.reported_by, issue.reported_by_name);
  for (const a of issue.actions) add(a.owner_user_id, a.owner_name);
  return [...found].map(([id, name]) => ({ id, name }));
}

async function peopleFor(
  scope: SafetyScope,
  issue: CaseDetail,
  me: Me
): Promise<People> {
  const members = await orNull(listMembers(scope));
  if (!members) return { gap: "unread", list: namedIn(issue, me), nameless: 0 };
  const list = members.data.flatMap((m) => {
    const name = m.name?.trim();
    if (!name) return [];
    const note = m.can_open_issues ? "" : " (cannot open safety issues)";
    return [{ id: m.user_id, name: `${name}${note}` }];
  });
  return {
    gap: members.count > members.data.length ? "more" : "none",
    list,
    nameless: members.data.length - list.length,
  };
}

/** One issue with everything its forms offer. */
export async function loadIssue(
  me: Me,
  slug: string,
  target: { id: string; programme: string }
): Promise<IssuePage | Refused> {
  try {
    if (!programmeAt(target.programme)) return { kind: "not-found" };
    const opened = await open(me.accessToken, slug, target.programme);
    if (opened.kind !== "ok") return opened;
    const { rights, scope, used } = opened;
    if (used.path !== target.programme) return { kind: "no-access" };
    const [issue, grid] = await Promise.all([
      getCase(scope, target.id),
      getRiskGrid(scope),
    ]);
    const working = rights.write && issue.status !== "closed";
    const writing =
      working &&
      issue.status === "investigating" &&
      (issue.investigation?.status ?? "draft") === "draft";
    const [people, factors] = await Promise.all([
      working
        ? peopleFor(scope, issue, me)
        : { gap: "none" as const, list: [], nameless: 0 },
      writing ? listFactors(scope) : [],
    ]);
    return {
      factors,
      grid,
      issue,
      kind: "ok",
      organisationName: opened.organisationName,
      people,
      programme: used,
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
    const opened = await open(accessToken, slug);
    if (opened.kind !== "ok") return opened;
    const programmes = opened.readable
      .filter((r) => r.rights.write)
      .map((r) => r.programme);
    let source: SourceIncident = null;
    if (incidentId && programmes.length > 0) {
      source = await getIncident(
        accessToken,
        opened.scope.organisationId,
        incidentId
      ).then(
        (incident) => ({ incident, kind: "ok" as const }),
        () => ({ kind: "unreadable" as const })
      );
    }
    return {
      kind: "ok",
      organisationName: opened.organisationName,
      /** Those the person may report to; a reader has none. */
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
  /** The person may raise a new one. */
  mayReport: boolean;
}

/** The safety issues raised from an incident; null when the person has no Safety. */
export async function loadIssuesOfIncident(
  accessToken: string,
  slug: string,
  incidentId: string
): Promise<IncidentIssues | null> {
  try {
    const opened = await open(accessToken, slug);
    if (opened.kind !== "ok") return null;
    const { readable: found, scope } = opened;
    const pages = await Promise.all(
      found.map(async ({ programme: { path } }) => ({
        page: await listCases(
          { ...scope, programme: path },
          { source: { id: incidentId, kind: INCIDENT } }
        ),
        path,
      }))
    );
    return {
      failed: false,
      issues: pages.flatMap(({ page, path }) =>
        page.data.map(({ id, reference, status, title }) => ({
          id,
          programme: path,
          reference,
          status,
          title,
        }))
      ),
      mayReport: found.some((r) => r.rights.write),
    };
  } catch {
    // The form asks for the rights again, so an unknown right may still try.
    return { failed: true, issues: [], mayReport: true };
  }
}
