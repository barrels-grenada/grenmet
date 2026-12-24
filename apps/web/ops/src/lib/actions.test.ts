import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  closeIncident: vi.fn(),
  createIncident: vi.fn(),
  createTimelineEntry: vi.fn(),
  createLogComment: vi.fn(),
  getIncident: vi.fn(),
  getLogEntry: vi.fn(),
  listLogEntries: vi.fn(),
  listIncidents: vi.fn(),
  createLogEntry: vi.fn(),
  listIncidentCategories: vi.fn(),
  listLogCategories: vi.fn(),
  listLogs: vi.fn(),
  listMyMemberships: vi.fn(),
  openIncident: vi.fn(),
  putIncidentWeather: vi.fn(),
}));

vi.mock("@/lib/api", () => {
  class OpsApiError extends Error {
    readonly status: number;
    constructor(status: number) {
      super(`Request failed (${status})`);
      this.status = status;
    }
  }
  return { ...api, OpsApiError };
});

import {
  addLogComment,
  addLogEntry,
  closeIncidentById,
  loadFormChoices,
  loadIncident,
  loadIncidentList,
  loadLogEntry,
  loadLogScreen,
  recordIncidentAction,
  reportIncident,
  setIncidentWeather,
} from "@/lib/actions";
import { OpsApiError } from "@/lib/api";

const membership = {
  status: "active",
  organisation: { id: "org-1", name: "GAA", slug: "gaa" },
};
const log = { id: "log-1", name: "Tower log", archived_at: null };

beforeEach(() => {
  vi.resetAllMocks();
  api.listMyMemberships.mockResolvedValue([membership]);
});

describe("addLogEntry", () => {
  it("writes to the first open log", async () => {
    api.listLogs.mockResolvedValue([
      { ...log, id: "old", archived_at: "2026-01-01T00:00:00Z" },
      log,
    ]);
    api.createLogEntry.mockResolvedValue({});
    const result = await addLogEntry("tok", "gaa", {
      text: "Runway swept",
      location: "RWY 10",
    });
    expect(result.kind).toBe("ok");
    expect(api.createLogEntry).toHaveBeenCalledWith("tok", "org-1", "log-1", {
      text: "Runway swept",
      location: "RWY 10",
    });
  });

  it("passes on when it happened", async () => {
    api.listLogs.mockResolvedValue([log]);
    api.createLogEntry.mockResolvedValue({});
    const occurred_at = "2026-12-23T12:05:00.000Z";
    await addLogEntry("tok", "gaa", { text: "x", occurred_at });
    expect(api.createLogEntry).toHaveBeenCalledWith("tok", "org-1", "log-1", {
      text: "x",
      occurred_at,
    });
  });

  it("sends the category, and says so when it is of another log", async () => {
    api.listLogs.mockResolvedValue([log]);
    api.createLogEntry.mockRejectedValue(new OpsApiError(422));
    const result = await addLogEntry("tok", "gaa", {
      category_id: "k2",
      text: "x",
    });
    expect(api.createLogEntry).toHaveBeenCalledWith("tok", "org-1", "log-1", {
      category_id: "k2",
      text: "x",
    });
    expect(result).toMatchObject({
      kind: "conflict",
      message: expect.stringContaining("of another log or no longer in use"),
    });
  });

  it("says so when there is no open log", async () => {
    api.listLogs.mockResolvedValue([]);
    expect((await addLogEntry("tok", "gaa", { text: "x" })).kind).toBe(
      "no-log"
    );
    expect(api.createLogEntry).not.toHaveBeenCalled();
  });

  it("does not write to a log id the organisation does not have", async () => {
    api.listLogs.mockResolvedValue([log]);
    const result = await addLogEntry("tok", "gaa", {
      text: "x",
      logId: "someone-elses",
    });
    expect(result.kind).toBe("no-log");
  });

  it("treats a slug the person does not belong to as not found", async () => {
    expect((await addLogEntry("tok", "other", { text: "x" })).kind).toBe(
      "not-found"
    );
  });

  it("maps 403 to forbidden and 401 to signed out", async () => {
    api.listLogs.mockRejectedValueOnce(new OpsApiError(403));
    expect((await addLogEntry("tok", "gaa", { text: "x" })).kind).toBe(
      "forbidden"
    );
    api.listLogs.mockRejectedValueOnce(new OpsApiError(401));
    expect((await addLogEntry("tok", "gaa", { text: "x" })).kind).toBe(
      "signed-out"
    );
  });
});

describe("reportIncident", () => {
  const input = { title: "Bird strike", exercise: false };

  it("creates the draft, then opens it", async () => {
    api.createIncident.mockResolvedValue({ id: "i1", reference: "INC-1" });
    api.openIncident.mockResolvedValue({});
    const result = await reportIncident("tok", "gaa", input);
    expect(result).toEqual({ kind: "ok", message: "INC-1 is open." });
    expect(api.openIncident).toHaveBeenCalledWith("tok", "org-1", "i1");
  });

  it("reports a saved draft when opening fails", async () => {
    api.createIncident.mockResolvedValue({ id: "i1", reference: "INC-1" });
    api.openIncident.mockRejectedValue(new OpsApiError(409));
    const result = await reportIncident("tok", "gaa", input);
    expect(result.kind).toBe("partial");
  });

  it("does not open anything when the create is refused", async () => {
    api.createIncident.mockRejectedValue(new OpsApiError(403));
    expect((await reportIncident("tok", "gaa", input)).kind).toBe("forbidden");
    expect(api.openIncident).not.toHaveBeenCalled();
  });
});

describe("loadFormChoices", () => {
  it("brings the categories and places of each open log", async () => {
    api.listLogs.mockResolvedValue([{ ...log, airport: "TGPY" }]);
    api.listIncidentCategories.mockResolvedValue([]);
    api.listLogCategories.mockResolvedValue([
      { archived_at: null, id: "k1", name: "Fuel", parent_id: null },
    ]);
    api.listLogEntries.mockResolvedValue({
      data: [{ location: "Stand 2", private: false }],
    });
    expect(await loadFormChoices("tok", "gaa")).toMatchObject({
      airports: { known: { code: "TGPY" } },
      logs: [{ categories: [{ id: "k1", name: "Fuel" }], id: "log-1" }],
      places: ["Stand 2"],
    });
  });

  it("reads the extras of the first ten logs only, and offers every log", async () => {
    api.listLogs.mockResolvedValue(
      Array.from({ length: 12 }, (_, at) => ({ ...log, id: `log-${at}` }))
    );
    api.listIncidentCategories.mockResolvedValue([]);
    api.listLogCategories.mockClear().mockResolvedValue([]);
    api.listLogEntries.mockResolvedValue({ data: [] });
    const { logs } = await loadFormChoices("tok", "gaa");
    expect(logs).toHaveLength(12);
    expect(api.listLogCategories).toHaveBeenCalledTimes(10);
  });

  it("does without the extras that fail or hang", async () => {
    vi.useFakeTimers();
    api.listLogs.mockResolvedValue([log]);
    api.listIncidentCategories.mockResolvedValue([]);
    api.listLogCategories.mockRejectedValue(new OpsApiError(500));
    api.listLogEntries.mockReturnValue(new Promise(() => undefined));
    const loading = loadFormChoices("tok", "gaa");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await loading).toMatchObject({
      logs: [{ categories: [], id: "log-1" }],
      places: [],
    });
    vi.useRealTimers();
  });
});

describe("setIncidentWeather", () => {
  const find = { how: "find", station: "TGPY" } as const;

  it("sends only what the API takes, and tells no report from a failure", async () => {
    api.putIncidentWeather.mockResolvedValue({});
    expect((await setIncidentWeather("tok", "gaa", "i1", find)).kind).toBe(
      "ok"
    );
    expect(api.putIncidentWeather).toHaveBeenCalledWith("tok", "org-1", "i1", {
      station: "TGPY",
    });
    api.putIncidentWeather.mockRejectedValue(new OpsApiError(404));
    expect((await setIncidentWeather("tok", "gaa", "i1", find)).kind).toBe(
      "not-found"
    );
    api.putIncidentWeather.mockRejectedValue(new OpsApiError(409));
    expect((await setIncidentWeather("tok", "gaa", "i1", find)).kind).toBe(
      "conflict"
    );
  });
});

describe("incident screens", () => {
  it("loads the list for a member and passes the status filter", async () => {
    api.listIncidents.mockResolvedValue({ data: [], count: 0 });
    const result = await loadIncidentList("tok", "gaa", "open");
    expect(result.kind).toBe("ok");
    expect(api.listIncidents).toHaveBeenCalledWith("tok", "org-1", "open");
  });

  it("answers not-found, without calling the API, for an organisation the person is not in", async () => {
    expect((await loadIncidentList("tok", "other")).kind).toBe("not-found");
    expect((await loadIncident("tok", "other", "i-1")).kind).toBe("not-found");
    expect(api.listIncidents).not.toHaveBeenCalled();
    expect(api.getIncident).not.toHaveBeenCalled();
  });

  it("maps the API refusals on a read", async () => {
    api.getIncident.mockRejectedValueOnce(new OpsApiError(403));
    expect((await loadIncident("tok", "gaa", "i-1")).kind).toBe("no-access");
    api.getIncident.mockRejectedValueOnce(new OpsApiError(404));
    expect((await loadIncident("tok", "gaa", "i-1")).kind).toBe("not-found");
    api.getIncident.mockRejectedValueOnce(new OpsApiError(401));
    expect((await loadIncident("tok", "gaa", "i-1")).kind).toBe("signed-out");
    api.getIncident.mockRejectedValueOnce(new OpsApiError(500));
    expect((await loadIncident("tok", "gaa", "i-1")).kind).toBe("unavailable");
  });

  it("records an action on the timeline", async () => {
    api.createTimelineEntry.mockResolvedValue({});
    const result = await recordIncidentAction("tok", "gaa", "i-1", {
      text: "Fire crew sent",
    });
    expect(result.kind).toBe("ok");
    expect(api.createTimelineEntry).toHaveBeenCalledWith(
      "tok",
      "org-1",
      "i-1",
      { text: "Fire crew sent" }
    );
  });

  it("shows a refused action as forbidden", async () => {
    api.createTimelineEntry.mockRejectedValue(new OpsApiError(403));
    expect(
      (await recordIncidentAction("tok", "gaa", "i-1", { text: "x" })).kind
    ).toBe("forbidden");
  });

  it("closes an incident and reports the reference", async () => {
    api.closeIncident.mockResolvedValue({ reference: "INC-2026-0001" });
    const result = await closeIncidentById("tok", "gaa", "i-1");
    expect(result).toEqual({ kind: "ok", message: "INC-2026-0001 is closed." });
  });

  it("reports a required checklist item still open (409) as a conflict, not a failure", async () => {
    api.closeIncident.mockRejectedValue(new OpsApiError(409));
    expect((await closeIncidentById("tok", "gaa", "i-1")).kind).toBe(
      "conflict"
    );
  });
});

describe("ops log screens", () => {
  it("lists the first open log's entries with the day window", async () => {
    api.listLogs.mockResolvedValue([
      { id: "old", name: "Old", archived_at: "2026-01-01T00:00:00Z" },
      log,
    ]);
    api.listLogEntries.mockResolvedValue({ data: [], next_cursor: null });
    const filters = { from: "a", to: "b", q: "fod" };
    const result = await loadLogScreen("tok", "gaa", filters);
    expect(result).toMatchObject({ kind: "ok", logId: "log-1" });
    expect(api.listLogEntries).toHaveBeenCalledWith(
      "tok",
      "org-1",
      "log-1",
      filters
    );
  });

  it("names the categories of what it shows, and does without when that fails", async () => {
    api.listLogs.mockResolvedValue([log]);
    api.listLogEntries.mockResolvedValue({ data: [{ category_id: "k2" }] });
    api.getLogEntry.mockResolvedValue({ category_id: "k2", log_id: "log-1" });
    api.listLogCategories.mockResolvedValue([
      { archived_at: null, id: "k1", name: "Airfield", parent_id: null },
      { archived_at: "2026-12-01", id: "k2", name: "Lamps", parent_id: "k1" },
    ]);
    const categories = { k1: "Airfield", k2: "Airfield / Lamps" };
    expect(await loadLogScreen("tok", "gaa", {})).toMatchObject({ categories });
    expect(await loadLogEntry("tok", "gaa", "e-1")).toMatchObject({
      categories,
    });
    expect(api.listLogCategories).toHaveBeenLastCalledWith(
      "tok",
      "org-1",
      "log-1",
      true
    );
    api.listLogCategories.mockRejectedValue(new OpsApiError(500));
    expect(await loadLogEntry("tok", "gaa", "e-1")).toMatchObject({
      categories: {},
      kind: "ok",
    });
  });

  it("ignores a log id that is not one of the organisation's open logs", async () => {
    api.listLogs.mockResolvedValue([log]);
    api.listLogEntries.mockResolvedValue({ data: [], next_cursor: null });
    await loadLogScreen("tok", "gaa", { logId: "someone-elses" });
    expect(api.listLogEntries.mock.calls[0]?.[2]).toBe("log-1");
  });

  it("has no page when the organisation has no open log", async () => {
    api.listLogs.mockResolvedValue([]);
    const result = await loadLogScreen("tok", "gaa", {});
    expect(result).toMatchObject({ kind: "ok", logId: null, page: null });
    expect(api.listLogEntries).not.toHaveBeenCalled();
  });

  it("is not-found for an organisation the person is not in and maps refusals", async () => {
    expect((await loadLogScreen("tok", "other", {})).kind).toBe("not-found");
    expect((await loadLogEntry("tok", "other", "e-1")).kind).toBe("not-found");
    api.listLogs.mockRejectedValueOnce(new OpsApiError(403));
    expect((await loadLogScreen("tok", "gaa", {})).kind).toBe("no-access");
    api.getLogEntry.mockRejectedValueOnce(new OpsApiError(404));
    expect((await loadLogEntry("tok", "gaa", "e-1")).kind).toBe("not-found");
  });

  it("adds a comment and shows a refusal (locked log) as a failure", async () => {
    api.createLogComment.mockResolvedValueOnce({});
    expect(
      (await addLogComment("tok", "gaa", "e-1", { text: "Done" })).kind
    ).toBe("ok");
    expect(api.createLogComment).toHaveBeenCalledWith("tok", "org-1", "e-1", {
      text: "Done",
    });
    api.createLogComment.mockRejectedValueOnce(new OpsApiError(403));
    expect((await addLogComment("tok", "gaa", "e-1", { text: "x" })).kind).toBe(
      "forbidden"
    );
  });
});
