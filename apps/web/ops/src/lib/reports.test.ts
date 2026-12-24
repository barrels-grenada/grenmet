import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
const setLogEntryFollowUp = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  // The operation runs on a client that hands its call to `request`.
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ headers, method, url, body }) =>
      Response.json(
        await request({
          method,
          ...(headers["Idempotency-Key"]
            ? { key: headers["Idempotency-Key"] }
            : {}),
          path: new URL(url).pathname.replace("/api/v1", ""),
          body: body === undefined ? undefined : JSON.parse(String(body)),
        })
      ),
  });
  const orgRequest: typeof actual.orgRequest = async (
    _token,
    _organisation,
    _parser,
    operation
  ) => (await operation(client)) as never;
  return { ...actual, orgRequest, setLogEntryFollowUp };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  return { ...actual, membershipFor };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import { flashValue, noticeFromFlash } from "@/lib/notice";
import { SAVED_ALREADY, STALE_FORM } from "@/lib/once";
import { dayToReport } from "@/lib/report-format";
import {
  changeActionSchema,
  changeProjectSchema,
  newActionSchema,
  newProjectSchema,
  saveReportSchema,
  startReportSchema,
} from "@/lib/report-inputs";
import { REPORT_PAGE, reportFormPage } from "@/lib/report-pages";
import {
  addAction,
  addProject,
  changeAction,
  changeProject,
  saveReport,
  startReport,
} from "@/lib/reports";

const REPORT = "/opslog/org/daily-reports/olr_1";
const form = (extra: Record<string, unknown>) =>
  saveReportSchema.parse({
    intent: "send",
    revision: "3",
    seen_key: "read",
    ...extra,
  });
const KEY = "00000000-0000-4000-8000-0000000000aa";
const VERSION = "2026-12-23T10:00:00.123456Z";
const calls = () => request.mock.calls.map(([call]) => call);

beforeEach(() => {
  vi.resetAllMocks();
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

describe("saving the daily report", () => {
  it("saves what was typed before it sends, with the new revision", async () => {
    request.mockResolvedValueOnce({ revision: 4 }).mockResolvedValueOnce({});
    const result = await saveReport(
      "tok",
      "gaa",
      "olr_1",
      form({ staffing: " One short\r\nall day ", works: "" })
    );
    expect(result).toEqual({
      kind: "ok",
      message: "The report is sent.",
      to: "/gaa/daily/olr_1",
    });
    expect(calls()).toEqual([
      {
        method: "PATCH",
        path: REPORT,
        body: {
          revision: 3,
          staffing: "One short\nall day",
          equipment: null,
          works: null,
          remark: null,
        },
      },
      {
        method: "POST",
        path: `${REPORT}/submit`,
        body: { revision: 4, reason: null, seen_key: "read" },
      },
    ]);
  });

  it("sends the key of what the person read, not of a later read", async () => {
    request
      .mockResolvedValueOnce({ revision: 4, seen_key: "later" })
      .mockRejectedValueOnce(new OpsApiError(409, "Read it again first."));
    const result = await saveReport("tok", "gaa", "olr_1", form({}));
    expect(calls().at(0)?.body).not.toHaveProperty("seen_key");
    expect(calls().at(1)?.body).toMatchObject({ seen_key: "read" });
    expect(result).toEqual({
      kind: "partial",
      message:
        "Your text is saved, but the report was not sent. Read it again first.",
    });
  });

  it("does not send when only saving", async () => {
    request.mockResolvedValueOnce({ revision: 4 });
    const result = await saveReport(
      "tok",
      "gaa",
      "olr_1",
      form({ intent: "save" })
    );
    expect(result.kind).toBe("ok");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("says the text is saved when only the send was refused", async () => {
    request
      .mockResolvedValueOnce({ revision: 4 })
      .mockRejectedValueOnce(new OpsApiError(422, "Say why it changes"));
    const result = await saveReport("tok", "gaa", "olr_1", form({}));
    expect(result).toEqual({
      kind: "partial",
      message:
        "Your text is saved, but the report was not sent. Say why it changes",
    });
  });

  it.each([
    new OpsApiError(502),
    new DOMException("The operation timed out", "TimeoutError"),
  ])(
    "does not claim to know what became of a send without an answer",
    async (error) => {
      request
        .mockResolvedValueOnce({ revision: 4 })
        .mockRejectedValueOnce(error);
      const result = await saveReport("tok", "gaa", "olr_1", form({}));
      expect(result).toMatchObject({ kind: "partial" });
      expect("message" in result && result.message).toContain(
        "not known whether the report was sent"
      );
    }
  );

  it("says how to keep the text when the report was saved in between", async () => {
    request.mockRejectedValueOnce(new OpsApiError(409, "Someone else changed"));
    const result = await saveReport("tok", "gaa", "olr_1", form({}));
    expect(result.kind).toBe("conflict");
    expect("message" in result && result.message).toContain(
      "Copy it, then open the report in a new tab"
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("opens the report it started", async () => {
    request.mockResolvedValueOnce({ id: "olr_9" });
    const result = await startReport("tok", "gaa", {
      day: "2026-12-23",
      airport: null,
    });
    expect(result).toMatchObject({ kind: "ok", to: "/gaa/daily/olr_9/edit" });
  });
});

describe("changing an action", () => {
  it.each([
    [
      { change: "start", version: VERSION },
      "POST",
      "/start",
      { expected_updated_at: VERSION },
    ],
    [
      { change: "drop", reason: "Not needed", version: VERSION },
      "POST",
      "/drop",
      {
        expected_updated_at: VERSION,
        reason: "Not needed",
      },
    ],
    [
      {
        change: "assign",
        due_on: "",
        owner_id: "",
        team: "Roads",
        version: VERSION,
      },
      "PATCH",
      "",
      {
        owner_id: null,
        expected_updated_at: VERSION,
        team: "Roads",
        due_on: null,
      },
    ],
  ])("sends %o to its own route", async (input, method, end, body) => {
    request.mockResolvedValueOnce({});
    await changeAction("tok", "gaa", "ole_1", changeActionSchema.parse(input));
    expect(calls()).toEqual([
      { method, path: `/opslog/org/actions/ole_1${end}`, body },
    ]);
  });

  const shown = {
    was_due_on: "2026-12-20",
    was_owner_id: "",
    was_team: "Roads",
  };
  const old = {
    change: "assign",
    due_on: "2026-12-20",
    owner_id: "",
    version: VERSION,
  };

  it("sends only the field that differs from what the form showed", async () => {
    request.mockResolvedValueOnce({});
    const input = { ...old, ...shown, due_on: "2027-01-08", team: "Roads" };
    await changeAction("tok", "gaa", "ole_1", changeActionSchema.parse(input));
    expect(calls().at(0)?.body).toEqual({
      due_on: "2027-01-08",
      expected_updated_at: VERSION,
    });
  });

  it("clears a field the person emptied, and writes nothing without a change", async () => {
    request.mockResolvedValueOnce({});
    const cleared = changeActionSchema.parse({ ...old, ...shown, team: "" });
    await changeAction("tok", "gaa", "ole_1", cleared);
    expect(calls()).toHaveLength(1);
    expect(calls().at(0)?.body).toEqual({
      expected_updated_at: VERSION,
      team: null,
    });
    const same = changeActionSchema.parse({ ...old, ...shown, team: "Roads" });
    expect((await changeAction("tok", "gaa", "ole_1", same)).kind).toBe("ok");
    expect(calls()).toHaveLength(1);
  });

  it.each([
    ["done", false],
    ["reopen", true],
  ] as const)("%s uses the log's follow-up", async (change, open) => {
    await changeAction("tok", "gaa", "ole_1", { change, version: VERSION });
    expect(setLogEntryFollowUp).toHaveBeenCalledWith(
      "tok",
      "org_1",
      "ole_1",
      open,
      VERSION
    );
  });

  it("refuses an id that is not one", async () => {
    const result = await changeAction("tok", "gaa", "..", {
      change: "start",
      version: VERSION,
    });
    expect(result.kind).toBe("failed");
    expect(request).not.toHaveBeenCalled();
  });

  it("links a new action to its record and shows it in the list", async () => {
    request.mockResolvedValueOnce({ id: "ole_7" });
    const result = await addAction("tok", "gaa", {
      log_id: "olg_1",
      text: "Order a lamp",
      owner_id: null,
      team: null,
      due_on: null,
      request: KEY,
      source_kind: "opslog.handover",
      source_id: "olh_1",
    });
    expect(result).toMatchObject({
      kind: "ok",
      to: "/gaa/actions?made=ole_7#ole_7",
    });
    expect(calls().at(0)?.body).toMatchObject({
      source: { kind: "opslog.handover", id: "olh_1" },
    });
  });
});

describe("the same form sent twice, or an old one", () => {
  it("carries its id, so the API makes one record", async () => {
    request.mockResolvedValue({ id: "ole_7" });
    const task = { log_id: "olg_1", text: "Order", request: KEY };
    await addAction("tok", "gaa", newActionSchema.parse(task));
    const project = { name: "Fence", request: KEY };
    await addProject("tok", "gaa", newProjectSchema.parse(project));
    const note = {
      change: "note",
      latest: "",
      next_step: "Lay it",
      percent: "4",
      request: KEY,
      state: "on_track",
    };
    await changeProject("tok", "gaa", "olp_1", changeProjectSchema.parse(note));
    expect(calls().map((c) => c.key)).toEqual([KEY, KEY, KEY]);
    for (const { body } of calls()) expect(body).not.toHaveProperty("request");
  });

  it("says which note of the project it was written over", async () => {
    const note = {
      change: "note",
      next_step: "Lay it",
      percent: "4",
      request: KEY,
      state: "on_track",
    };
    const newer = "Somebody wrote a newer note.";
    request.mockResolvedValueOnce({});
    request.mockRejectedValueOnce(new OpsApiError(409, newer));
    const results: unknown[] = [];
    for (const latest of ["", "oln_1"]) {
      const input = changeProjectSchema.parse({ ...note, latest });
      results.push(await changeProject("tok", "gaa", "olp_1", input));
    }
    expect(calls().map(({ body }) => body)).toEqual([
      expect.objectContaining({ expected_latest_id: null }),
      expect.objectContaining({ expected_latest_id: "oln_1" }),
    ]);
    expect(calls().at(0)?.body).not.toHaveProperty("latest");
    expect(results.at(1)).toEqual({ kind: "conflict", message: newer });
  });

  it("says that it was saved when it comes again with other words", async () => {
    const reused =
      "This Idempotency-Key was already used with a different request";
    request.mockRejectedValueOnce(new OpsApiError(409, reused));
    const result = await addProject("tok", "gaa", {
      airport: null,
      name: "Fence",
      request: KEY,
    });
    expect(result).toMatchObject({ kind: "conflict", message: SAVED_ALREADY });
  });

  it("says which version of the action it is about", async () => {
    request.mockResolvedValue({});
    const version = VERSION;
    for (const input of [
      { change: "drop", reason: "Not needed", version },
      { change: "assign", team: "Roads", version },
    ]) {
      const parsed = changeActionSchema.parse(input);
      await changeAction("tok", "gaa", "ole_1", parsed);
    }
    for (const { body } of calls()) {
      expect(body).toMatchObject({ expected_updated_at: version });
    }
    await changeAction("tok", "gaa", "ole_1", { change: "done", version });
    expect(setLogEntryFollowUp.mock.calls.at(0)?.at(4)).toBe(version);
  });
});

describe("a save without a clear answer", () => {
  const lost = new DOMException("The operation timed out", "TimeoutError");

  it.each([lost, new OpsApiError(502), new Error("not the expected answer")])(
    "does not say that it failed (%s)",
    async (error) => {
      request.mockRejectedValueOnce(error);
      const result = await addAction("tok", "gaa", {
        log_id: "olg_1",
        text: "Order a lamp",
        owner_id: null,
        team: null,
        due_on: null,
        request: KEY,
      });
      expect(result).toMatchObject({
        kind: "unsure",
        message: expect.stringContaining("could not confirm"),
      });
    }
  );

  it("says that it failed when nothing was sent yet", async () => {
    membershipFor.mockRejectedValueOnce(lost);
    const result = await saveReport("tok", "gaa", "olr_1", form({}));
    expect(result.kind).toBe("failed");
    expect(request).not.toHaveBeenCalled();
  });
});

describe("the day offered for a report", () => {
  const nothingSent = () => false;

  it("is the day that ended, until six in the morning in Grenada", () => {
    const at = (now: string) => dayToReport("2027-01-01", now, nothingSent);
    expect(at("2027-01-01T04:10:00Z")).toBe("2026-12-31");
    expect(at("2027-01-01T09:59:00Z")).toBe("2026-12-31");
    expect(at("2027-01-01T10:00:00Z")).toBe("2027-01-01");
  });

  it("is today once the day before is sent", () => {
    expect(
      dayToReport(
        "2027-01-01",
        "2027-01-01T05:00:00Z",
        (d) => d === "2026-12-31"
      )
    ).toBe("2027-01-01");
  });
});

describe("the forms", () => {
  it("need a reason, a real day and a percentage", () => {
    expect(
      changeActionSchema.safeParse({
        change: "drop",
        reason: " ",
        version: VERSION,
      }).success
    ).toBe(false);
    expect(startReportSchema.safeParse({ day: "2026-02-31" }).success).toBe(
      false
    );
    expect(
      changeProjectSchema.safeParse({
        change: "note",
        state: "on_track",
        percent: "101",
        latest: "",
        next_step: "Go on",
        request: KEY,
      }).success
    ).toBe(false);
  });

  it("are refused without what the page put in them", () => {
    const note = { next_step: "Go", percent: "1", state: "on_track" };
    for (const parsed of [
      saveReportSchema.safeParse({ intent: "send", revision: "3" }),
      changeActionSchema.safeParse({ change: "done" }),
      changeActionSchema.safeParse({ change: "reopen" }),
      changeActionSchema.safeParse({ change: "drop", reason: "No" }),
      changeActionSchema.safeParse({ change: "assign", team: "Roads" }),
      newActionSchema.safeParse({ log_id: "olg_1", text: "Order" }),
      newProjectSchema.safeParse({ name: "Fence" }),
      changeProjectSchema.safeParse({ ...note, change: "note", latest: "" }),
      changeProjectSchema.safeParse({ ...note, change: "note", request: KEY }),
    ]) {
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([
        STALE_FORM,
      ]);
    }
  });

  it("know the page they are on, for a notice and for sign-in", () => {
    for (const [route, page] of [
      ["daily", "/gaa/daily"],
      ["daily/olr_1/save", "/gaa/daily/olr_1/edit"],
      ["actions", "/gaa/actions"],
      ["actions/ole_1/change", "/gaa/actions"],
      ["projects/olp_1/change", "/gaa/projects"],
    ] as const) {
      expect(reportFormPage("gaa", route)).toBe(page);
      expect(REPORT_PAGE.test(page)).toBe(true);
    }
    expect(reportFormPage("gaa", "daily/../save")).toBeNull();
    expect(REPORT_PAGE.test("/gaa/incidents")).toBe(false);
  });

  it("say so when somebody else signed in since", () => {
    expect(
      noticeFromFlash(flashValue("other-person", "report-save"))?.text
    ).toBe(
      "Somebody else signed in on this browser after the page was opened, so nothing was saved. The text you typed was not kept."
    );
  });

  it("say what became of a plain post", () => {
    expect(noticeFromFlash(flashValue("ok", "action-new"))).toEqual({
      good: true,
      text: "The action is in the list.",
    });
    expect(
      noticeFromFlash(flashValue("failed", "report-save"))?.text
    ).toContain("The text you typed was not kept.");
  });
});
