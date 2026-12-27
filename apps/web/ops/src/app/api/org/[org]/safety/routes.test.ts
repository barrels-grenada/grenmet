import type { CaseDetail } from "@barrelsgd/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import { seenPrint } from "@/lib/safety/seen";
import {
  AT,
  aGrid,
  anAction,
  anInvestigation,
  anIssue,
  aRisk,
  LATER,
  ME,
  OTHER,
} from "@/test/safety-fixtures";
import { POST as change } from "./[programme]/[id]/[change]/route";
import { POST as report } from "./new/route";

const ORIGIN = "https://ops.barrels.gd";
const REQUEST = "00000000-0000-4000-8000-0000000000aa";
const PAGE = "/gaa/safety/safety/cas_1";
const at = "2026-12-20T12:00:00Z";
const incident = {
  id: "inc_1",
  reference: "INC-1",
  status: "open",
  title: "Debris",
  summary: null,
  category_id: null,
  location: null,
  exercise: false,
  reported_by: OTHER,
  reported_by_name: null,
  occurred_at: at,
  opened_at: at,
  closed_at: null,
  closed_by: null,
  created_at: at,
  updated_at: at,
  checks: [],
  timeline: [],
  notes: [],
};

let grid: ReturnType<typeof aGrid>;
let issue: CaseDetail;
/** The writes that reached FastAPI: method, path and body. */
let writes: { body: unknown; call: string; key: string | null }[];
let answer: (call: string) => Response;

beforeEach(() => {
  grid = aGrid();
  issue = anIssue();
  writes = [];
  answer = () => Response.json(issue);
  getSession.mockResolvedValue({ accessToken: "tok", userId: ME });
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    if (path === "/organisations/mine") {
      return Response.json([
        {
          joined_at: at,
          membership_id: "m1",
          organisation: {
            id: "org-1",
            kind: "client",
            name: "Test Airport",
            slug: "gaa",
            status: "active",
          },
          role: "member",
          status: "active",
        },
      ]);
    }
    if (path.startsWith("/incidents/")) return Response.json(incident);
    if (path.endsWith("/risk-grid")) return Response.json(grid);
    if (init.method === "GET") return Response.json(issue);
    const call = `${init.method} ${path}`;
    writes.push({
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      call,
      key: new Headers(init.headers).get("idempotency-key"),
    });
    return answer(call);
  });
});

afterEach(() => vi.unstubAllGlobals());

function request(path: string, own: Record<string, string>, json = false) {
  const body = { writer: ME, ...own };
  return new Request(`${ORIGIN}/api/org/gaa/safety/${path}`, {
    body: json ? JSON.stringify(body) : new URLSearchParams(body),
    headers: {
      host: "ops.barrels.gd",
      origin: ORIGIN,
      ...(json ? { "content-type": "application/json" } : {}),
    },
    method: "POST",
  });
}

function send(
  name: string,
  body: Record<string, string>,
  json = false,
  programme = "safety"
) {
  return change(request(`${programme}/cas_1/${name}`, body, json), {
    params: Promise.resolve({
      change: name,
      id: "cas_1",
      org: "gaa",
      programme,
    }),
  });
}

describe("the guards", () => {
  it("refuses another origin before it asks who is there", async () => {
    getSession.mockClear();
    const foreign = new Request(
      `${ORIGIN}/api/org/gaa/safety/safety/cas_1/stage`,
      {
        body: new URLSearchParams({ to: "assessing" }),
        headers: { host: "ops.barrels.gd", origin: "https://cap.barrels.gd" },
        method: "POST",
      }
    );
    const response = await change(foreign, {
      params: Promise.resolve({
        change: "stage",
        id: "cas_1",
        org: "gaa",
        programme: "safety",
      }),
    });
    expect(response.status).toBe(403);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("sends a signed-out form through sign-in, back to the issue", async () => {
    getSession.mockResolvedValue(null);
    const response = await send("stage", { to: "assessing" });
    const to = new URL(response.headers.get("location") ?? "");
    expect(to.pathname).toBe("/signin");
    expect(to.searchParams.get("returnTo")).toBe(PAGE);
  });

  it("saves nothing in the name of somebody who signed in since", async () => {
    const seen = seenPrint(issue, "stage");
    const mine = { seen, to: "assessing", writer: ME };
    getSession.mockResolvedValue({ accessToken: "theirs", userId: OTHER });
    const refused = await send("stage", mine, true);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ kind: "other-person" });
    expect(writes).toEqual([]);
    getSession.mockResolvedValue({ accessToken: "tok", userId: ME });
    expect((await send("stage", mine, true)).status).toBe(201);
    expect(writes).toHaveLength(1);
  });

  it("leaves another person's text out of a plain refusal", async () => {
    const note = "Only the first account should see this note";
    getSession.mockResolvedValue({ accessToken: "theirs", userId: OTHER });
    const response = await send("action-progress", { note, writer: ME });
    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain("What was typed is not shown here.");
    expect(html).not.toContain(note);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("knows no other change and no other programme", async () => {
    expect((await send("delete", {})).status).toBe(404);
    const seen = seenPrint(issue, "stage");
    const response = await send(
      "stage",
      { seen, to: "assessing" },
      true,
      "aviation-security"
    );
    expect(response.status).toBe(422);
    expect(writes).toEqual([]);
  });
});

describe("a change", () => {
  it("goes through and returns to the issue with a fixed code", async () => {
    const response = await send("stage", {
      seen: seenPrint(issue, "stage"),
      to: "assessing",
    });
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe(PAGE);
    expect(response.cookies.get("ops_flash")).toMatchObject({
      path: PAGE,
      value: "ok.issue-stage",
    });
    expect(writes).toMatchObject([
      {
        body: { expected_updated_at: AT, status: "assessing" },
        call: "POST /cases/org/safety/cases/cas_1/status",
      },
    ]);
  });

  it("tells a script where to go and leaves the notice for that page", async () => {
    const response = await send(
      "stage",
      { seen: seenPrint(issue, "stage"), to: "assessing" },
      true
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "ok", to: PAGE });
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.issue-stage");
  });

  it("reads the grid square into likelihood and severity", async () => {
    answer = () => Response.json(aRisk({ index: "4B" }));
    await send("risk", {
      kind: "initial",
      rationale: "",
      risk: "4B.intolerable",
      seen: seenPrint(issue, "risk"),
    });
    expect(writes[0]?.body).toEqual({
      expected_band: "intolerable",
      expected_case_updated_at: AT,
      expected_latest_id: null,
      kind: "initial",
      likelihood: 4,
      rationale: null,
      severity: "B",
    });
  });

  it("collects the whys in order and leaves empty pairs out", async () => {
    issue = anIssue({
      investigation: anInvestigation(),
      status: "investigating",
    });
    answer = () => Response.json(anInvestigation());
    await send("whys", {
      answer1: "It was faded",
      answer3: "No budget",
      root_cause: "No plan",
      seen: seenPrint(issue, "whys"),
      why1: "Why was it missed?",
      why2: " ",
      why3: "Why was it faded?",
    });
    expect(writes[0]?.body).toEqual({
      expected_updated_at: AT,
      root_cause: "No plan",
      why_steps: [
        { answer: "It was faded", question: "Why was it missed?" },
        { answer: "No budget", question: "Why was it faded?" },
      ],
    });
  });

  it("sends only the ticked factors", async () => {
    issue = anIssue({
      investigation: anInvestigation(),
      status: "investigating",
    });
    answer = () => Response.json(anInvestigation());
    await send("factors", {
      factor_cfa_00000000000000ff: "on",
      "factor_../../x": "on",
      seen: seenPrint(issue, "factors"),
    });
    expect(writes[0]?.body).toEqual({
      contributing_factor_ids: ["cfa_00000000000000ff"],
      expected_updated_at: AT,
    });
  });

  it("says that the note was kept when only marking as done failed", async () => {
    issue = anIssue({ actions: [anAction()], status: "actions" });
    answer = (call) =>
      call.startsWith("PATCH")
        ? Response.json(anAction())
        : Response.json({ detail: "x" }, { status: 409 });
    const response = await send(
      "action-progress",
      {
        action: "caa_1",
        note: "Painted",
        seen: seenPrint(issue, "action", "caa_1"),
        next: "done",
      },
      true
    );
    expect(response.status).toBe(207);
    expect((await response.json()).message).toContain("note is saved");
  });
});

describe("an action marked as done", () => {
  it.each(["action-edit", "action-progress"])(
    "takes no %s until it is open again",
    async (name) => {
      issue = anIssue({
        actions: [anAction({ status: "done" })],
        status: "actions",
      });
      const body = {
        action: "caa_1",
        due: "2027-01-05",
        note: "x",
        owner: ME,
        seen: seenPrint(issue, "action", "caa_1"),
        title: "Another",
      };
      const response = await send(name, body, true);
      expect(response.status).toBe(409);
      expect((await response.json()).message).toContain("marked as done");
      expect(writes).toEqual([]);
    }
  );

  it("does not say that marking failed when the answer never came", async () => {
    issue = anIssue({ actions: [anAction()], status: "actions" });
    answer = (call) => {
      if (call.startsWith("PATCH")) return Response.json(anAction());
      throw new TypeError("network");
    };
    const response = await send("action-progress", {
      action: "caa_1",
      next: "done",
      note: "Painted",
      seen: seenPrint(issue, "action", "caa_1"),
    });
    const html = await response.text();
    expect(html).toContain("Only a part was saved");
    expect(html).toContain("could not confirm whether the action");
  });
});

describe("the version of each change", () => {
  const working = (over: Partial<CaseDetail>) =>
    anIssue({ status: "investigating", updated_at: LATER, ...over });

  it("is null while no investigation is stored", async () => {
    issue = working({});
    answer = () => Response.json(anInvestigation());
    await send("happened", { seen: seenPrint(issue, "happened") });
    expect(writes[0]?.body).toMatchObject({ expected_updated_at: null });
  });

  it("is the one of the record that changes, not of the issue", async () => {
    issue = working({
      actions: [anAction()],
      investigation: anInvestigation(),
      risk_assessments: [aRisk()],
    });
    const calls: [string, Record<string, string>][] = [
      ["approve", { seen: seenPrint(issue, "review") }],
      [
        "accept",
        { assessment: "car_1", note: "x", seen: seenPrint(issue, "risk") },
      ],
      [
        "action-status",
        {
          action: "caa_1",
          seen: seenPrint(issue, "action-check", "caa_1"),
          status: "verified",
        },
      ],
    ];
    for (const [name, body] of calls) await send(name, body);
    expect(
      writes.map(
        (w) => (w.body as { expected_updated_at: string }).expected_updated_at
      )
    ).toEqual([AT, AT, AT]);
  });

  it("follows the note when the action is then marked as done", async () => {
    issue = working({ actions: [anAction()] });
    answer = () => Response.json(anAction({ updated_at: LATER }));
    await send("action-progress", {
      action: "caa_1",
      next: "done",
      note: "Painted",
      seen: seenPrint(issue, "action", "caa_1"),
    });
    expect(writes.map((w) => w.body)).toEqual([
      { expected_updated_at: AT, progress_note: "Painted" },
      { expected_updated_at: LATER, status: "done" },
    ]);
  });
});

describe("two people at once", () => {
  it("records no level the person never saw, and shows the new grid", async () => {
    grid.cells["4B"] = "acceptable";
    answer = () =>
      Response.json(
        {
          current_band: "acceptable",
          detail:
            "The risk grid has changed: this square has another level now",
        },
        { status: 409 }
      );
    const response = await send(
      "risk",
      {
        kind: "initial",
        risk: "4B.intolerable",
        seen: seenPrint(issue, "risk"),
      },
      true
    );
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.message).toContain("The risk grid was changed");
    expect(body.again.grid.cells["4B"]).toBe("acceptable");
    expect(writes[0]?.body).toMatchObject({ expected_band: "intolerable" });
  });

  it("sends which rating and which grid the person saw", async () => {
    issue = anIssue({
      risk_assessments: [aRisk({ id: "car_1" }), aRisk({ id: "car_2" })],
    });
    answer = () =>
      Response.json(
        {
          detail: "The risk grid has changed. Read it again before assessing.",
        },
        { status: 409 }
      );
    const body = {
      grid: LATER,
      kind: "residual",
      request: REQUEST,
      risk: "3C.tolerable",
      seen: seenPrint(issue, "risk"),
    };
    const response = await send("risk", body, true);
    expect((await response.json()).again.grid).toMatchObject({ custom: false });
    await send("risk", { ...body, grid: "" }, true);
    expect(writes).toMatchObject([
      {
        body: { expected_grid_updated_at: LATER, expected_latest_id: "car_2" },
        key: REQUEST,
      },
      { body: { expected_grid_updated_at: null }, key: REQUEST },
    ]);
  });

  const typed = "My <b>long</b> account of the event";

  it("writes nothing when the part changed since it was opened", async () => {
    issue = anIssue({
      investigation: anInvestigation(),
      status: "investigating",
    });
    const seen = seenPrint(issue, "happened");
    issue = anIssue({
      investigation: anInvestigation({ what_happened: "Their words" }),
      status: "investigating",
    });
    const response = await send(
      "happened",
      { seen, what_happened: typed },
      true
    );
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.message).toContain("Somebody else changed");
    expect(body.again.now).toContainEqual({
      label: "What happened",
      text: "Their words",
    });
    expect(writes).toEqual([]);

    answer = () => Response.json(anInvestigation());
    const again = await send(
      "happened",
      { seen: body.again.seen, what_happened: typed },
      true
    );
    expect(again.status).toBe(201);
    expect(writes[0]?.body).toMatchObject({ what_happened: typed });
  });

  it("shows their change also when it came between our read and the write", async () => {
    const seen = seenPrint(issue, "details");
    answer = () => {
      issue = anIssue({ title: "Theirs", updated_at: LATER });
      return Response.json(
        {
          detail: "This record has changed. Read it again before saving.",
          updated_at: LATER,
        },
        { status: 409 }
      );
    };
    const response = await send("details", { seen, title: "Mine" }, true);
    expect(response.status).toBe(409);
    expect((await response.json()).again.now).toContainEqual({
      label: "Short title",
      text: "Theirs",
    });
    expect(writes[0]?.body).toMatchObject({ expected_updated_at: AT });
  });

  it("changes nothing in an issue that was closed meanwhile", async () => {
    const seen = seenPrint(issue, "details");
    issue = anIssue({ status: "closed" });
    const response = await send("details", { seen, title: "Mine" }, true);
    expect((await response.json()).message).toContain("This issue is closed");
    expect(writes).toEqual([]);
  });

  it("gives the typed text back with scripts off, as text and not in a cookie", async () => {
    issue = anIssue({ title: "Changed by them" });
    const response = await send("details", {
      description: typed,
      location: "",
      occurred: "",
      seen: seenPrint(anIssue(), "details"),
      title: "Mine",
    });
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    const html = await response.text();
    expect(html).toContain("My &lt;b&gt;long&lt;/b&gt; account of the event");
    expect(html).toContain(`href="${PAGE}"`);
    expect(html).toContain("What the issue says now");
    expect(html).toContain("Changed by them");
  });

  it("does not approve an investigation that is not the one on the screen", async () => {
    issue = anIssue({
      investigation: anInvestigation({
        status: "submitted",
        submitted_by: OTHER,
      }),
      status: "investigating",
    });
    const seen = seenPrint(issue, "review");
    issue = anIssue({
      investigation: anInvestigation({
        root_cause: "Rewritten",
        status: "submitted",
        submitted_by: OTHER,
      }),
      status: "investigating",
    });
    const response = await send("approve", { seen }, true);
    expect(response.status).toBe(409);
    // A decision needs the whole record, so it cannot be repeated from here.
    expect(await response.json()).not.toHaveProperty("again");
    expect(writes).toEqual([]);
  });
});

describe("a refusal by FastAPI", () => {
  const accept = () =>
    send(
      "accept",
      { assessment: "car_1", note: "Needed", seen: seenPrint(issue, "risk") },
      true
    );
  beforeEach(() => {
    issue = anIssue({ risk_assessments: [aRisk()] });
  });

  it.each([
    {
      detail: "Your role in this organisation does not allow this",
      status: 403,
      words: "Your role does not allow this",
    },
    {
      detail:
        "A risk is accepted by someone other than the person who assessed it",
      status: 403,
      words: "somebody else must accept it",
    },
    {
      detail: "This risk is already accepted",
      status: 409,
      words: "already accepted",
    },
  ])("is said in plain words ($status)", async ({ detail, status, words }) => {
    answer = () => Response.json({ detail }, { status });
    const response = await accept();
    expect(response.status).toBe(status);
    expect((await response.json()).message).toContain(words);
  });

  it("never shows a reason it does not know, and does not claim to know the outcome", async () => {
    answer = () =>
      Response.json({ detail: "secret internals" }, { status: 409 });
    expect((await (await accept()).json()).message).not.toContain("secret");
    answer = () => {
      throw new TypeError("network");
    };
    expect((await (await accept()).json()).message).toContain(
      "could not confirm"
    );
  });
});

describe("a new issue", () => {
  const post = (body: Record<string, string>, json = false) =>
    report(request("new", { programme: "safety", ...body }, json), {
      params: Promise.resolve({ org: "gaa" }),
    });

  it("opens the issue it made, in Grenada time and linked to the incident", async () => {
    const response = await post({
      incident: "inc_1",
      occurred: "2026-12-23T21:05",
      title: "Debris on the apron",
    });
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe(PAGE);
    expect(response.cookies.get("ops_flash")).toMatchObject({
      path: PAGE,
      value: "ok.issue-new",
    });
    expect(writes[0]?.body).toEqual({
      description: null,
      location: null,
      occurred_at: "2026-12-24T01:05:00.000Z",
      source: { id: "inc_1", kind: "incidents.incident" },
      title: "Debris on the apron",
    });
  });

  it("carries the id of the form, so a second send makes no second issue", async () => {
    const mine = { request: REQUEST, title: "Debris" };
    await post(mine);
    await post(mine);
    await send("action-new", {
      due: "2027-01-10",
      owner: OTHER,
      request: REQUEST,
      title: "Sweep",
    });
    expect(writes.map((w) => w.key)).toEqual([REQUEST, REQUEST, REQUEST]);
    expect(writes[0]?.body).not.toHaveProperty("request");
    answer = () =>
      Response.json(
        {
          detail:
            "This Idempotency-Key was already used with a different request",
        },
        { status: 409 }
      );
    const other = await post({ ...mine, title: "Other" }, true);
    expect((await other.json()).message).toContain("saved already");
  });

  it("asks for a title and keeps the description", async () => {
    const response = await post({
      description: "Long text",
      incident: "inc_1",
      title: " ",
    });
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain("Give the issue a short title.");
    expect(html).toContain('href="/gaa/safety/new?incident=inc_1"');
    expect(html).toContain("Long text");
    expect(writes).toEqual([]);
  });
});

describe("a decision about a report that changed", () => {
  it("goes with the version of the report too, so a correction on its way stops it", async () => {
    issue = anIssue({
      actions: [anAction({ done_at: AT, done_by: OTHER, status: "done" })],
      investigation: anInvestigation(),
      risk_assessments: [aRisk()],
      status: "investigating",
      updated_at: LATER,
    });
    const review = { seen: seenPrint(issue, "review") };
    const risk = { seen: seenPrint(issue, "risk") };
    const action = {
      action: "caa_1",
      seen: seenPrint(issue, "action-check", "caa_1"),
    };
    await send("submit", review);
    await send("approve", review);
    await send("return", { ...review, reason: "Say more" });
    await send("waive", { ...review, reason: "Not needed" });
    await send("accept", { ...risk, assessment: "car_1", note: "Watched" });
    await send("risk", { ...risk, kind: "residual", risk: "3C.tolerable" });
    await send("action-status", { ...action, status: "verified" });
    expect(writes).toHaveLength(7);
    for (const { body } of writes) {
      expect(body).toMatchObject({ expected_case_updated_at: LATER });
    }
  });

  it("closes on the rating the page showed and keeps the note when there is another", async () => {
    issue = anIssue({
      risk_assessments: [
        aRisk({ id: "car_1", kind: "initial" }),
        aRisk({ id: "car_2", kind: "residual" }),
      ],
      status: "monitoring",
    });
    const body = { reason: "Repaired", seen: seenPrint(issue, "stage") };
    answer = () =>
      Response.json(
        { detail: "This record has changed. Read it again before saving." },
        { status: 409 }
      );
    const response = await send("close", body, true);
    expect(response.status).toBe(409);
    expect((await response.json()).message).toContain("Somebody else changed");
    const page = await send("close", body);
    expect(await page.text()).toContain("Repaired");
    expect(writes).toHaveLength(2);
    expect(writes[0]?.body).toMatchObject({
      expected_latest_id: "car_2",
      status: "closed",
    });
    issue = {
      ...issue,
      risk_assessments: [
        ...issue.risk_assessments,
        aRisk({ id: "car_3", kind: "residual" }),
      ],
    };
    expect((await send("close", body, true)).status).toBe(409);
    expect(writes).toHaveLength(2);
  });

  const before = () =>
    anIssue({
      description: "A loose sign",
      investigation: anInvestigation(),
      status: "investigating",
    });

  it.each([
    ["close", "stage", { no_risk: "yes", reason: "Nothing was found" }],
    ["approve", "review", {}],
    ["accept", "risk", { assessment: "car_1", note: "Watched" }],
  ] as const)("refuses %s", async (name, part, body) => {
    const seen = seenPrint(before(), part);
    issue = { ...before(), description: "The sign fell on a person" };
    const response = await send(name, { ...body, seen }, true);
    expect(response.status).toBe(409);
    expect(writes).toEqual([]);
  });

  it.each([
    [{ description: "The sign fell on a person" }, {}],
    // Opened again and done again, in the same words.
    [{}, { done_at: LATER }],
  ])(
    "checks no action that was done against other facts (%o)",
    async (facts, redone) => {
      const done = anAction({ done_at: AT, status: "done" });
      issue = anIssue({ actions: [done], status: "actions" });
      const seen = seenPrint(issue, "action-check", "caa_1");
      const body = { action: "caa_1", seen, status: "verified" };
      issue = { ...issue, ...facts, actions: [{ ...done, ...redone }] };
      const response = await send("action-status", body, true);
      expect(response.status).toBe(409);
      expect(writes).toEqual([]);
    }
  );

  it("does not take a corrected title for a change of the time", async () => {
    issue = { ...issue, occurred_at: "2026-12-19T14:05:37Z" };
    const seen = seenPrint(issue, "details");
    await send("details", {
      description: "x",
      location: "",
      occurred: "2026-12-19T10:05",
      seen,
      title: "Corrected",
    });
    expect(writes[0]?.body).not.toHaveProperty("occurred_at");
    await send("details", {
      description: "x",
      location: "",
      occurred: "2026-12-19T10:06",
      seen,
      title: "Corrected",
    });
    expect(writes[1]?.body).toMatchObject({
      occurred_at: expect.stringContaining("2026-12-19T14:06"),
    });
  });
});
