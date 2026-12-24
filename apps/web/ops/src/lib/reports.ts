import "server-only";

import {
  opsLogActionPageSchema,
  opsLogActionPublicSchema,
  opsLogPeopleSchema,
  opsLogProjectListSchema,
  opsLogProjectPublicSchema,
  opsLogReportDraftSchema,
  opsLogReportListSchema,
  opsLogReportPublicSchema,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { failure, loadFailure, membershipFor } from "@/lib/actions";
import {
  listLogs,
  OpsApiError,
  orgRequest,
  safeId,
  setLogEntryFollowUp,
} from "@/lib/api";
import { getAuthConfig } from "@/lib/auth-config";
import type {
  ChangeAction,
  ChangeProject,
  NewAction,
  SaveReport,
} from "@/lib/report-inputs";

const PDF_TIMEOUT_MS = 30_000;
export const ACTIONS_ON_PAGE = 50;
export const REPORTS_ON_PAGE = 31;

/** What a 409 means for each write when the API gave no words; also for scripts-off notices. */
export const REPORT_CONFLICTS = {
  report: "Someone else changed this report. Read it again before you save.",
  action: "That action is closed, or its log is archived. Check the list.",
  project: "That project is archived. Check the list.",
};

type Failed = ReturnType<typeof loadFailure>;
type Load<T> = Promise<
  { kind: "ok"; organisationName: string; data: T } | Failed
>;

/** Reads for one organisation; a slug the person is not in is "not-found". */
async function load<T>(
  token: string,
  slug: string,
  read: (orgId: string) => Promise<T>
): Load<T> {
  try {
    const membership = await membershipFor(token, slug);
    if (!membership) return { kind: "not-found" };
    const { id, name } = membership.organisation;
    return { kind: "ok", organisationName: name, data: await read(id) };
  } catch (error) {
    return loadFailure(error);
  }
}

/** Writes keep the API's own sentence: it says what to do next. */
function refusal(error: unknown, conflict: string): ActionResult {
  const result = failure(error);
  const said = error instanceof OpsApiError ? error.detail : undefined;
  if (result.kind === "conflict") {
    return { kind: "conflict", message: said ?? conflict };
  }
  return said && (result.kind === "failed" || result.kind === "forbidden")
    ? { kind: result.kind, message: said }
    : result;
}

const SEND_UNKNOWN =
  "Your text is saved, but no answer came back, so it is not known whether the report was sent. Read the page again and look at its versions before you send it once more.";

/** The API said no. Anything else (no answer, a broken one) leaves it open. */
function wasRefused(error: unknown): boolean {
  return (
    error instanceof OpsApiError && error.status >= 400 && error.status < 500
  );
}

async function write(
  token: string,
  slug: string,
  conflict: string,
  run: (orgId: string) => Promise<ActionResult>
): Promise<ActionResult> {
  try {
    const membership = await membershipFor(token, slug);
    if (!membership) return { kind: "not-found" };
    return await run(membership.organisation.id);
  } catch (error) {
    return refusal(error, conflict);
  }
}

const REPORTS = "/opslog/org/daily-reports";

// --- the daily report ---------------------------------------------------------

export function loadReports(token: string, slug: string, skip = 0) {
  return load(token, slug, (orgId) =>
    orgRequest(
      "GET",
      `${REPORTS}?skip=${skip}&limit=${REPORTS_ON_PAGE}`,
      opsLogReportListSchema,
      token,
      orgId
    )
  );
}

export function loadReport(
  token: string,
  slug: string,
  id: string,
  version?: number
) {
  const query = version ? `?version=${version}` : "";
  return load(token, slug, (orgId) =>
    orgRequest(
      "GET",
      `${REPORTS}/${safeId(id)}${query}`,
      opsLogReportPublicSchema,
      token,
      orgId
    )
  );
}

export function loadDraft(token: string, slug: string, id: string) {
  return load(token, slug, (orgId) =>
    orgRequest(
      "GET",
      `${REPORTS}/${safeId(id)}/draft`,
      opsLogReportDraftSchema,
      token,
      orgId
    )
  );
}

export function startReport(
  token: string,
  slug: string,
  input: { day: string; airport: string | null }
) {
  return write(token, slug, REPORT_CONFLICTS.report, async (orgId) => {
    const draft = await orgRequest(
      "POST",
      REPORTS,
      opsLogReportDraftSchema,
      token,
      orgId,
      input
    );
    const to = `/${encodeURIComponent(slug)}/daily/${encodeURIComponent(draft.id)}/edit`;
    return { kind: "ok", message: "The report is open.", to };
  });
}

/** Save the typed fields and, for "send", keep the report as a version. */
export function saveReport(
  token: string,
  slug: string,
  id: string,
  { intent, reason, ...fields }: SaveReport
) {
  return write(token, slug, REPORT_CONFLICTS.report, async (orgId) => {
    const path = `${REPORTS}/${safeId(id)}`;
    const saved = await orgRequest(
      "PATCH",
      path,
      opsLogReportDraftSchema,
      token,
      orgId,
      fields
    );
    if (intent === "save") {
      return { kind: "ok", message: "The report is saved." };
    }
    try {
      await orgRequest(
        "POST",
        `${path}/submit`,
        opsLogReportPublicSchema,
        token,
        orgId,
        { revision: saved.revision, reason }
      );
    } catch (error) {
      if (!wasRefused(error)) {
        return { kind: "partial", message: SEND_UNKNOWN };
      }
      const why = refusal(error, REPORT_CONFLICTS.report);
      if (!("message" in why)) return why;
      return {
        kind: "partial",
        message: `Your text is saved, but the report was not sent. ${why.message}`,
      };
    }
    const to = `/${encodeURIComponent(slug)}/daily/${encodeURIComponent(id)}`;
    return { kind: "ok", message: "The report is sent.", to };
  });
}

/** The PDF of a version, body unread; a number is the status to answer. */
export async function fetchReportPdf(
  token: string,
  slug: string,
  id: string,
  version?: number
): Promise<Response | number> {
  try {
    const membership = await membershipFor(token, slug);
    if (!membership) return 404;
    const config = getAuthConfig();
    const query = version ? `?version=${version}` : "";
    const response = await fetch(
      `${config.authApiBaseUrl}${config.authApiPrefix}${REPORTS}/${safeId(id)}/pdf${query}`,
      {
        cache: "no-store",
        headers: {
          authorization: `Bearer ${token}`,
          "x-barrels-organisation": membership.organisation.id,
        },
        signal: AbortSignal.timeout(PDF_TIMEOUT_MS),
      }
    );
    return response.ok ? response : response.status;
  } catch (error) {
    return error instanceof OpsApiError ? error.status : 502;
  }
}

// --- actions ------------------------------------------------------------------

/** Null when the person may not give actions to others: the forms stay away. */
async function peopleOrNull(token: string, orgId: string) {
  try {
    return await orgRequest(
      "GET",
      "/opslog/org/people",
      opsLogPeopleSchema,
      token,
      orgId
    );
  } catch (error) {
    if (error instanceof OpsApiError && error.status === 403) return null;
    throw error;
  }
}

export function loadActions(
  token: string,
  slug: string,
  filters: { finished: boolean; mine: boolean; skip: number }
) {
  const query = new URLSearchParams({
    show: filters.finished ? "finished" : "unfinished",
    mine: String(filters.mine),
    skip: String(filters.skip),
    limit: String(ACTIONS_ON_PAGE),
  });
  return load(token, slug, async (orgId) => {
    const [page, people, logs] = await Promise.all([
      orgRequest(
        "GET",
        `/opslog/org/actions?${query.toString()}`,
        opsLogActionPageSchema,
        token,
        orgId
      ),
      peopleOrNull(token, orgId),
      listLogs(token, orgId),
    ]);
    return {
      page,
      people: people?.data ?? null,
      peopleLeftOut: people?.left_out ?? 0,
      logs: logs.filter((log) => !log.archived_at),
    };
  });
}

export function addAction(token: string, slug: string, input: NewAction) {
  const { log_id, source_kind, source_id, ...body } = input;
  return write(token, slug, REPORT_CONFLICTS.action, async (orgId) => {
    const made = await orgRequest(
      "POST",
      `/opslog/org/logs/${safeId(log_id)}/actions`,
      opsLogActionPublicSchema,
      token,
      orgId,
      source_kind && source_id
        ? { ...body, source: { kind: source_kind, id: source_id } }
        : body
    );
    const at = encodeURIComponent(made.id);
    // The whole list with the new action marked, not the form it came from.
    const to = `/${encodeURIComponent(slug)}/actions?made=${at}#${at}`;
    return { kind: "ok", message: "The action is in the list.", to };
  });
}

export function changeAction(
  token: string,
  slug: string,
  id: string,
  input: ChangeAction
) {
  return write(token, slug, REPORT_CONFLICTS.action, async (orgId) => {
    const path = `/opslog/org/actions/${safeId(id)}`;
    const send = (method: "POST" | "PATCH", to: string, body?: unknown) =>
      orgRequest(method, to, opsLogActionPublicSchema, token, orgId, body);
    if (input.change === "done" || input.change === "reopen") {
      await setLogEntryFollowUp(token, orgId, id, input.change === "reopen");
    } else if (input.change === "start") {
      await send("POST", `${path}/start`);
    } else if (input.change === "drop") {
      await send("POST", `${path}/drop`, { reason: input.reason });
    } else {
      const { change: _change, ...body } = input;
      await send("PATCH", path, body);
    }
    return { kind: "ok", message: "The action is changed." };
  });
}

// --- projects -----------------------------------------------------------------

export function loadProjects(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [projects, reports] = await Promise.all([
      orgRequest(
        "GET",
        "/opslog/org/projects",
        opsLogProjectListSchema,
        token,
        orgId
      ),
      orgRequest(
        "GET",
        `${REPORTS}?limit=1`,
        opsLogReportListSchema,
        token,
        orgId
      ),
    ]);
    return { projects: projects.data, airports: reports.airports };
  });
}

export function addProject(
  token: string,
  slug: string,
  input: { name: string; airport: string | null }
) {
  return write(token, slug, REPORT_CONFLICTS.project, async (orgId) => {
    await orgRequest(
      "POST",
      "/opslog/org/projects",
      opsLogProjectPublicSchema,
      token,
      orgId,
      input
    );
    return { kind: "ok", message: "The project is in the list." };
  });
}

export function changeProject(
  token: string,
  slug: string,
  id: string,
  input: ChangeProject
) {
  return write(token, slug, REPORT_CONFLICTS.project, async (orgId) => {
    const path = `/opslog/org/projects/${safeId(id)}`;
    if (input.change === "archive") {
      await orgRequest("PATCH", path, opsLogProjectPublicSchema, token, orgId, {
        archived: true,
      });
      return { kind: "ok", message: "The project left the report." };
    }
    const { change: _change, ...note } = input;
    await orgRequest(
      "POST",
      `${path}/notes`,
      opsLogProjectPublicSchema,
      token,
      orgId,
      note
    );
    return { kind: "ok", message: "The note of this week is saved." };
  });
}
