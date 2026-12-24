import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "https://api.test",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@/lib/actions", async (load) => ({
  ...(await load<typeof import("@/lib/actions")>()),
  membershipFor: () =>
    Promise.resolve({ organisation: { id: "org_1", name: "Example Airport" } }),
}));

import * as reports from "@/lib/reports";
import * as safety from "@/lib/safety/api";

const fetchMock = vi.fn();
const T = "tok";
const S = {
  accessToken: T,
  organisationId: "org_1",
  programme: "safety",
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(() =>
    Promise.resolve(Response.json({ detail: "No." }, { status: 409 }))
  );
  vi.stubGlobal("fetch", fetchMock);
});

/** Everything that went over the network, as "METHOD path?query body". */
function sent() {
  return Promise.all(
    fetchMock.mock.calls.map(async ([input, init]) => {
      const request = new Request(input, init);
      expect(request.headers.get("authorization")).toBe("Bearer tok");
      expect(request.headers.get("x-barrels-organisation")).toBe("org_1");
      const { pathname, search } = new URL(request.url);
      const line = `${request.method} ${pathname.replace("/api/v1", "")}${search}`;
      const body = await request.text();
      return body ? `${line} ${body}` : line;
    })
  );
}

const REPORTS = "/opslog/org/daily-reports";
const version = { expected_version: 2 } as never;
const reason = { expected_version: 2, reason: "r" } as never;
const body = { title: "t" } as never;

describe("what the report pages send", () => {
  it.each<[string, () => Promise<unknown>, string[]]>([
    [
      "reports",
      () => reports.loadReports(T, "gaa", 31),
      [`GET ${REPORTS}?skip=31&limit=31`],
    ],
    [
      "report",
      () => reports.loadReport(T, "gaa", "olr_1"),
      [`GET ${REPORTS}/olr_1`],
    ],
    [
      "report version",
      () => reports.loadReport(T, "gaa", "olr_1", 2),
      [`GET ${REPORTS}/olr_1?version=2`],
    ],
    [
      "draft",
      () => reports.loadDraft(T, "gaa", "olr_1"),
      [`GET ${REPORTS}/olr_1/draft`],
    ],
    [
      "PDF",
      () => reports.fetchReportPdf(T, "gaa", "olr_1"),
      [`GET ${REPORTS}/olr_1/pdf`],
    ],
    [
      "PDF of a version",
      () => reports.fetchReportPdf(T, "gaa", "olr_1", 3),
      [`GET ${REPORTS}/olr_1/pdf?version=3`],
    ],
    [
      "new report",
      () =>
        reports.startReport(T, "gaa", { day: "2026-12-23", airport: "TGPY" }),
      [`POST ${REPORTS} {"day":"2026-12-23","airport":"TGPY"}`],
    ],
    [
      "actions",
      () =>
        reports.loadActions(T, "gaa", {
          finished: false,
          mine: false,
          skip: 0,
        }),
      [
        "GET /opslog/org/actions?show=unfinished&mine=false&skip=0&limit=50",
        "GET /opslog/org/people",
        "GET /opslog/org/logs",
      ],
    ],
    [
      "new action",
      () =>
        reports.addAction(T, "gaa", {
          log_id: "olg_1",
          text: "t",
          owner_id: null,
          team: null,
          due_on: null,
        } as never),
      [
        'POST /opslog/org/logs/olg_1/actions {"text":"t","owner_id":null,"team":null,"due_on":null}',
      ],
    ],
    [
      "projects",
      () => reports.loadProjects(T, "gaa"),
      ["GET /opslog/org/projects", `GET ${REPORTS}?limit=1`],
    ],
    [
      "new project",
      () =>
        reports.addProject(T, "gaa", {
          name: "n",
          airport: null,
          request: "00000000-0000-4000-8000-0000000000aa",
        }),
      ['POST /opslog/org/projects {"name":"n","airport":null}'],
    ],
    [
      "archive a project",
      () =>
        reports.changeProject(T, "gaa", "olp_1", {
          change: "archive",
        } as never),
      ['PATCH /opslog/org/projects/olp_1 {"archived":true}'],
    ],
    [
      "note of the week",
      () =>
        reports.changeProject(T, "gaa", "olp_1", {
          change: "note",
          next_step: "Go on",
        } as never),
      ['POST /opslog/org/projects/olp_1/notes {"next_step":"Go on"}'],
    ],
  ])("%s", async (_name, call, lines) => {
    await call();
    expect(await sent()).toEqual(lines);
  });

  it("hands back the PDF unread, and a refusal as its status", async () => {
    expect(await reports.fetchReportPdf(T, "gaa", "olr_1")).toBe(409);
    fetchMock.mockResolvedValueOnce(
      new Response("%PDF", { headers: { "content-type": "application/pdf" } })
    );
    const answer = await reports.fetchReportPdf(T, "gaa", "olr_1");
    expect(answer).toBeInstanceOf(Response);
    expect((answer as Response).bodyUsed).toBe(false);
    expect(await (answer as Response).text()).toBe("%PDF");
    fetchMock.mockRejectedValueOnce(new Error("no answer"));
    expect(await reports.fetchReportPdf(T, "gaa", "olr_1")).toBe(502);
  });
});

const ORG = "/cases/org/safety";
const CASE = `${ORG}/cases/cas_1`;

describe("what the safety pages send", () => {
  it.each<[string, () => Promise<unknown>, string]>([
    ["access", () => safety.getAccess(S), `GET ${ORG}/me`],
    ["work", () => safety.getWork(S), `GET ${ORG}/work`],
    ["members", () => safety.listMembers(S), `GET ${ORG}/members?size=1000`],
    ["grid", () => safety.getRiskGrid(S), `GET ${ORG}/risk-grid`],
    ["factors", () => safety.listFactors(S), `GET ${ORG}/contributing-factors`],
    [
      "issues",
      () => safety.listCases(S, {}),
      `GET ${ORG}/cases?page=1&size=100`,
    ],
    [
      "issues, filtered",
      () =>
        safety.listCases(S, {
          openOnly: true,
          page: 2,
          size: 5,
          source: { id: "ole_1", kind: "opslog.entry" },
          status: "open" as never,
        }),
      `GET ${ORG}/cases?page=2&size=5&status=open&open_only=true&source_kind=opslog.entry&source_id=ole_1`,
    ],
    ["issue", () => safety.getCase(S, "cas_1"), `GET ${CASE}`],
    [
      "new issue",
      () => safety.createCase(S, body),
      `POST ${ORG}/cases {"title":"t"}`,
    ],
    [
      "change",
      () => safety.updateCase(S, "cas_1", body),
      `PATCH ${CASE} {"title":"t"}`,
    ],
    [
      "status",
      () => safety.changeCaseStatus(S, "cas_1", body),
      `POST ${CASE}/status {"title":"t"}`,
    ],
    [
      "risk",
      () => safety.assessRisk(S, "cas_1", body),
      `POST ${CASE}/risk-assessments {"title":"t"}`,
    ],
    [
      "accept risk",
      () => safety.acceptRisk(S, "cas_1", "cra_1", body),
      `POST ${CASE}/risk-assessments/cra_1/acceptance {"title":"t"}`,
    ],
    [
      "new action",
      () => safety.createAction(S, "cas_1", body),
      `POST ${CASE}/actions {"title":"t"}`,
    ],
    [
      "action",
      () => safety.updateAction(S, "cas_1", "cac_1", body),
      `PATCH ${CASE}/actions/cac_1 {"title":"t"}`,
    ],
    [
      "action status",
      () => safety.changeActionStatus(S, "cas_1", "cac_1", body),
      `POST ${CASE}/actions/cac_1/status {"title":"t"}`,
    ],
    [
      "investigation",
      () => safety.writeInvestigation(S, "cas_1", body),
      `PATCH ${CASE}/investigation {"title":"t"}`,
    ],
    [
      "submit",
      () => safety.decideInvestigation(S, "cas_1", "submit", version),
      `POST ${CASE}/investigation/submit {"expected_version":2}`,
    ],
    [
      "approve",
      () => safety.decideInvestigation(S, "cas_1", "approve", version),
      `POST ${CASE}/investigation/approve {"expected_version":2}`,
    ],
    [
      "return",
      () => safety.decideWithReason(S, "cas_1", "return", reason),
      `POST ${CASE}/investigation/return {"expected_version":2,"reason":"r"}`,
    ],
    [
      "waive",
      () => safety.decideWithReason(S, "cas_1", "waiver", reason),
      `POST ${CASE}/investigation/waiver {"expected_version":2,"reason":"r"}`,
    ],
  ])("%s", async (_name, call, line) => {
    await expect(call()).rejects.toMatchObject({
      name: "OpsApiError",
      status: 409,
      detail: "No.",
    });
    expect(await sent()).toEqual([line]);
  });

  it("refuses an id that is not one before anything is sent", async () => {
    for (const bad of ["..", "a/b", ""]) {
      const calls: (() => Promise<unknown>)[] = [
        () => safety.getCase(S, bad),
        () => safety.updateAction(S, "cas_1", bad, body),
        () => safety.getAccess({ ...S, programme: bad }),
      ];
      for (const call of calls) {
        await expect(Promise.resolve().then(call)).rejects.toMatchObject({
          status: 404,
        });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
