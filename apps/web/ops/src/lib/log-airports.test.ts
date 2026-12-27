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
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions", async (load) => ({
  ...(await load<typeof import("@/lib/actions")>()),
  membershipFor,
}));

import {
  airportChoices,
  loadLogAirports,
  logAirportSchema,
  mayChangeLogs,
  setLogAirport,
} from "@/lib/log-airports";

const log = {
  id: "olg_1",
  name: "Operations",
  description: null,
  edit_rule: "open",
  edit_window_minutes: null,
  automatic_entries: true,
  airport: "TGPY",
  archived_at: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};
const fetchMock = vi.fn();
const ARCHIVE = /archive/iu;

/** The list answers with `log`; the change with what the test gives. */
function answerChange(body: unknown, status = 200, can_manage = true) {
  fetchMock.mockImplementation((input, init) =>
    Promise.resolve(
      new Request(input, init).method === "GET"
        ? Response.json({ data: [log], can_manage })
        : Response.json(body, { status })
    )
  );
}

function changes() {
  return fetchMock.mock.calls
    .map(([input, init]) => new Request(input, init))
    .filter((request) => request.method !== "GET");
}

const set = (airport: string | null, seen: string | null = "TGPY") =>
  setLogAirport("tok", "gaa", "olg_1", { airport, seen });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

describe("the airport of a log", () => {
  it("is read with its log", async () => {
    answerChange({});
    expect(await loadLogAirports("tok", "gaa")).toEqual({
      kind: "ok",
      organisationName: "Example Airport",
      data: {
        mayChange: true,
        logs: [{ id: "olg_1", name: "Operations", airport: "TGPY" }],
      },
    });
    expect(await mayChangeLogs("tok", "gaa")).toBe(true);
  });

  it("is offered only to those who may change it, and not when unread", async () => {
    answerChange({}, 200, false);
    expect(await mayChangeLogs("tok", "gaa")).toBe(false);
    fetchMock.mockRejectedValue(new Error("no answer"));
    expect(await mayChangeLogs("tok", "gaa")).toBe(false);
  });

  it("counts as saved when the log already has it", async () => {
    answerChange({ detail: "Not asked." }, 409);
    expect(await set("TGPY", null)).toEqual({
      kind: "ok",
      message: "Operations: Maurice Bishop International (TGPY).",
    });
    expect(changes()).toEqual([]);
  });

  it.each([
    ["TGPZ", "Operations: Herbert A. Blaize (TGPZ)."],
    [null, "Operations: Airport not named."],
  ])("is set to %s and nothing else changes", async (airport, message) => {
    answerChange({ ...log, airport });
    expect(await set(airport)).toEqual({ kind: "ok", message });
    const [change, ...more] = changes();
    expect(more).toEqual([]);
    expect(change?.method).toBe("PATCH");
    expect(new URL(change?.url ?? "").pathname).toBe(
      "/api/v1/opslog/org/logs/olg_1"
    );
    expect(await change?.json()).toEqual({ airport });
  });

  it("stays once a report of it was sent, in plain words", async () => {
    answerChange({ detail: "Words of the API." }, 409);
    const result = await set("TGPZ");
    expect(result.kind).toBe("conflict");
    expect(result).toHaveProperty(
      "message",
      expect.stringContaining(
        "“Operations” keeps Maurice Bishop International (TGPY). A daily report of that airport was sent"
      )
    );
  });

  it("names who to ask for a log of another airport", async () => {
    answerChange({ detail: "Archive it and start a new log." }, 409);
    const { message } = (await set("TGPZ")) as { message: string };
    expect(message).toContain("contact Barrels support");
    expect(message).not.toMatch(ARCHIVE);
  });

  it("is not changed from a page that shows another one", async () => {
    answerChange(log);
    expect(await set("TGPZ", null)).toMatchObject({
      kind: "conflict",
      message: expect.stringContaining("Someone else changed this log"),
    });
    expect(changes()).toEqual([]);
  });

  it("says when the role does not allow it", async () => {
    answerChange({ detail: "Missing permission" }, 403);
    expect((await set("TGPZ")).kind).toBe("forbidden");
  });

  it("offers its own airport, also one without a name here", () => {
    expect(airportChoices(null)).toEqual([null, "TGPY", "TGPZ"]);
    expect(airportChoices("TGPY")).toEqual([null, "TGPY", "TGPZ"]);
    expect(airportChoices("TBPB")).toEqual([null, "TGPY", "TGPZ", "TBPB"]);
  });

  it("needs a confirmation, both fields and a code of four letters", () => {
    const confirmed = "yes";
    expect(
      logAirportSchema.parse({ airport: "", confirmed, seen: "TGPY" })
    ).toEqual({ airport: null, confirmed, seen: "TGPY" });
    const unconfirmed = logAirportSchema.safeParse({
      airport: "TGPZ",
      seen: "TGPY",
    });
    expect(unconfirmed.error?.issues[0]?.message).toBe(
      "Tick the box to confirm the airport first."
    );
    expect(
      logAirportSchema.safeParse({ airport: "TGPY", confirmed }).success
    ).toBe(false);
    expect(
      logAirportSchema.safeParse({ airport: "x", confirmed, seen: "" }).success
    ).toBe(false);
  });
});
