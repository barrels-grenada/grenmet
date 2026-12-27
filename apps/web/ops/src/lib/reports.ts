import "server-only";

import type { OpsLogReportDraft } from "@barrelsgd/api-client";
import {
  opsLogActionPageSchema,
  opsLogActionPublicSchema,
  opsLogPeopleSchema,
  opsLogProjectListSchema,
  opsLogProjectPublicSchema,
  opsLogReportDraftSchema,
  opsLogReportListSchema,
  opsLogReportPublicSchema,
  opslogCreateAction,
  opslogCreateDailyReport,
  opslogCreateProject,
  opslogCreateProjectNote,
  opslogDropAction,
  opslogGetDailyReport,
  opslogGetDailyReportDraft,
  opslogGetDailyReportPdf,
  opslogListActions,
  opslogListDailyReports,
  opslogListPeople,
  opslogListProjects,
  opslogStartAction,
  opslogSubmitDailyReport,
  opslogUpdateAction,
  opslogUpdateDailyReport,
  opslogUpdateProject,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { failure, loadFailure, membershipFor } from "@/lib/actions";
import {
  listLogs,
  OpsApiError,
  orgRequest,
  PDF_TIMEOUT_MS,
  safeId,
  send,
  setLogEntryFollowUp,
} from "@/lib/api";
import { ONCE_REASONS, onceHeaders } from "@/lib/once";
import type {
  ChangeAction,
  ChangeProject,
  NewAction,
  NewProject,
  SaveReport,
} from "@/lib/report-inputs";

export const ACTIONS_ON_PAGE = 50;
export const REPORTS_ON_PAGE = 31;

/** What a 409 means for each write when the API gave no words; also for scripts-off notices. */
export const REPORT_CONFLICTS = {
  report: "Someone else changed this report. Read it again before you save.",
  action:
    "That action was changed or closed after you opened the list, or its log is archived. Check the list.",
  project: "That project is archived. Check the list.",
};

/** Said while the typed text is still on the screen. It can be their own save too. */
const REPORT_CHANGED =
  "This report was saved again after you opened it, so nothing was saved now. Your text is still here. Copy it, then open the report in a new tab and add it there.";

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
  const detail = error instanceof OpsApiError ? error.detail : undefined;
  const said = detail && (ONCE_REASONS[detail] ?? detail);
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

const UNSURE =
  "We could not confirm whether this was saved. Your text is still here. Look at the page in a new tab before you send it again.";

/** A failed write never says "not saved" when that is not known. */
async function write(
  token: string,
  slug: string,
  conflict: string,
  run: (orgId: string) => Promise<ActionResult>
): Promise<ActionResult> {
  let membership: Awaited<ReturnType<typeof membershipFor>>;
  try {
    membership = await membershipFor(token, slug);
  } catch (error) {
    return refusal(error, conflict);
  }
  if (!membership) return { kind: "not-found" };
  try {
    return await run(membership.organisation.id);
  } catch (error) {
    return wasRefused(error)
      ? refusal(error, conflict)
      : { kind: "unsure", message: UNSURE };
  }
}

// --- the daily report ---------------------------------------------------------

export function loadReports(token: string, slug: string, skip = 0) {
  return load(token, slug, (orgId) =>
    orgRequest(token, orgId, opsLogReportListSchema, (client) =>
      opslogListDailyReports({
        client,
        query: { skip, limit: REPORTS_ON_PAGE },
      }).unwrap()
    )
  );
}

export function loadReport(
  token: string,
  slug: string,
  id: string,
  version?: number
) {
  return load(token, slug, (orgId) => {
    const path = { report_id: safeId(id) };
    const query = { version: version || undefined };
    return orgRequest(token, orgId, opsLogReportPublicSchema, (client) =>
      opslogGetDailyReport({ client, path, query }).unwrap()
    );
  });
}

export function loadDraft(token: string, slug: string, id: string) {
  return load(token, slug, (orgId) => {
    const path = { report_id: safeId(id) };
    return orgRequest(token, orgId, opsLogReportDraftSchema, (client) =>
      opslogGetDailyReportDraft({ client, path }).unwrap()
    );
  });
}

export function startReport(
  token: string,
  slug: string,
  input: { day: string; airport: string | null }
) {
  return write(token, slug, REPORT_CONFLICTS.report, async (orgId) => {
    const draft = await orgRequest(
      token,
      orgId,
      opsLogReportDraftSchema,
      (client) => opslogCreateDailyReport({ client, body: input }).unwrap()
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
  { intent, reason, seen_key, ...fields }: SaveReport
) {
  return write(token, slug, REPORT_CONFLICTS.report, async (orgId) => {
    const path = { report_id: safeId(id) };
    let saved: OpsLogReportDraft;
    try {
      saved = await orgRequest(
        token,
        orgId,
        opsLogReportDraftSchema,
        (client) =>
          opslogUpdateDailyReport({ client, path, body: fields }).unwrap()
      );
    } catch (error) {
      // The API's "read it again" would drop the text if it were done here.
      if (error instanceof OpsApiError && error.status === 409) {
        return { kind: "conflict", message: REPORT_CHANGED };
      }
      throw error;
    }
    if (intent === "save") {
      return { kind: "ok", message: "The report is saved." };
    }
    try {
      const body = { revision: saved.revision, reason, seen_key };
      await orgRequest(token, orgId, opsLogReportPublicSchema, (client) =>
        opslogSubmitDailyReport({ client, path, body }).unwrap()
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
    const path = { report_id: safeId(id) };
    const query = { version: version || undefined };
    const { response } = await send(
      token,
      membership.organisation.id,
      (client) =>
        opslogGetDailyReportPdf({ client, path, query, parseAs: "stream" }),
      PDF_TIMEOUT_MS
    );
    return response;
  } catch (error) {
    return error instanceof OpsApiError ? error.status : 502;
  }
}

// --- actions ------------------------------------------------------------------

/** Null when the person may not give actions to others: the forms stay away. */
async function peopleOrNull(token: string, orgId: string) {
  try {
    return await orgRequest(token, orgId, opsLogPeopleSchema, (client) =>
      opslogListPeople({ client }).unwrap()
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
  const query = {
    show: filters.finished ? ("finished" as const) : ("unfinished" as const),
    mine: filters.mine,
    skip: filters.skip,
    limit: ACTIONS_ON_PAGE,
  };
  return load(token, slug, async (orgId) => {
    const [page, people, logs] = await Promise.all([
      orgRequest(token, orgId, opsLogActionPageSchema, (client) =>
        opslogListActions({ client, query }).unwrap()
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
  const { log_id, request, source_kind, source_id, ...body } = input;
  return write(token, slug, REPORT_CONFLICTS.action, async (orgId) => {
    const path = { log_id: safeId(log_id) };
    const source =
      source_kind && source_id
        ? { kind: source_kind, id: source_id }
        : undefined;
    const made = await orgRequest(
      token,
      orgId,
      opsLogActionPublicSchema,
      (client) =>
        opslogCreateAction({
          client,
          path,
          body: { ...body, source },
          headers: onceHeaders(request),
        }).unwrap()
    );
    const at = encodeURIComponent(made.id);
    // The whole list with the new action marked, not the form it came from.
    const to = `/${encodeURIComponent(slug)}/actions?made=${at}#${at}`;
    return { kind: "ok", message: "The action is in the list.", to };
  });
}

type Assignment = Extract<ChangeAction, { change: "assign" }>;

/**
 * Only what the person changed, so an old form cannot put back an owner or a
 * date that a colleague changed after it was opened.
 */
function reassigned(input: Assignment) {
  return {
    ...(input.owner_id === input.was_owner_id
      ? {}
      : { owner_id: input.owner_id }),
    ...(input.team === input.was_team ? {} : { team: input.team }),
    ...(input.due_on === input.was_due_on ? {} : { due_on: input.due_on }),
  };
}

export function changeAction(
  token: string,
  slug: string,
  id: string,
  input: ChangeAction
) {
  return write(token, slug, REPORT_CONFLICTS.action, async (orgId) => {
    const path = { entry_id: safeId(id) };
    const change = (operation: Parameters<typeof orgRequest>[3]) =>
      orgRequest(token, orgId, opsLogActionPublicSchema, operation);
    if (input.change === "done" || input.change === "reopen") {
      const open = input.change === "reopen";
      await setLogEntryFollowUp(token, orgId, id, open, input.version);
    } else if (input.change === "start") {
      const body = { expected_updated_at: input.version };
      await change((client) =>
        opslogStartAction({ client, path, body }).unwrap()
      );
    } else if (input.change === "drop") {
      const body = {
        reason: input.reason,
        expected_updated_at: input.version,
      };
      await change((client) =>
        opslogDropAction({ client, path, body }).unwrap()
      );
    } else {
      const changed = reassigned(input);
      const body = { ...changed, expected_updated_at: input.version };
      if (Object.keys(changed).length === 0) {
        return { kind: "ok", message: "Nothing was changed." };
      }
      await change((client) =>
        opslogUpdateAction({ client, path, body }).unwrap()
      );
    }
    return { kind: "ok", message: "The action is changed." };
  });
}

// --- projects -----------------------------------------------------------------

export function loadProjects(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [projects, reports] = await Promise.all([
      orgRequest(token, orgId, opsLogProjectListSchema, (client) =>
        opslogListProjects({ client }).unwrap()
      ),
      orgRequest(token, orgId, opsLogReportListSchema, (client) =>
        opslogListDailyReports({ client, query: { limit: 1 } }).unwrap()
      ),
    ]);
    return { projects: projects.data, airports: reports.airports };
  });
}

export function addProject(
  token: string,
  slug: string,
  { request, ...body }: NewProject
) {
  return write(token, slug, REPORT_CONFLICTS.project, async (orgId) => {
    await orgRequest(token, orgId, opsLogProjectPublicSchema, (client) =>
      opslogCreateProject({
        client,
        body,
        headers: onceHeaders(request),
      }).unwrap()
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
    const path = { project_id: safeId(id) };
    if (input.change === "archive") {
      await orgRequest(token, orgId, opsLogProjectPublicSchema, (client) =>
        opslogUpdateProject({ client, path, body: { archived: true } }).unwrap()
      );
      return { kind: "ok", message: "The project left the report." };
    }
    const { change: _change, latest, request, ...note } = input;
    await orgRequest(token, orgId, opsLogProjectPublicSchema, (client) =>
      opslogCreateProjectNote({
        client,
        path,
        body: { ...note, expected_latest_id: latest },
        headers: onceHeaders(request),
      }).unwrap()
    );
    return { kind: "ok", message: "The note of this week is saved." };
  });
}
