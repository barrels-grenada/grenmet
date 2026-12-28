import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ body, headers, method, url }) => {
      const key = new Headers(headers).get("Idempotency-Key");
      return Response.json(
        await request({
          body: body === undefined ? undefined : JSON.parse(String(body)),
          ...(key ? { key } : {}),
          method,
          path: new URL(url).pathname.replace("/api/v1", ""),
        })
      );
    },
  });
  const orgRequest: typeof actual.orgRequest = async (
    _token,
    _organisation,
    _parser,
    operation
  ) => (await operation(client)) as never;
  return { ...actual, orgRequest };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  return { ...actual, membershipFor };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import { print } from "@/lib/inspections/drafts";
import { INSPECTION_PAGE, inspectionFormPage } from "@/lib/inspections/pages";
import {
  CHECKLIST_CHANGES,
  CHECKLIST_CONFLICT,
  changePlan,
  describedAs,
  makeChecklist,
  makePlan,
  NAME_TAKEN,
  PLAN_CONFLICT,
} from "@/lib/inspections/setup";
import {
  CHECKLIST_STEPS,
  newPlanSchema,
  PLAN_STEPS,
} from "@/lib/inspections/setup-inputs";
import { DRAFT_NOTE, STARTER_BODY } from "@/lib/inspections/starters";
import { noticeFrom } from "@/lib/notice";

const KEY = "00000000-0000-4000-8000-0000000000aa";
const ID = "itp_0123456789abcdef";
const AT = `/inspections/org/templates/${ID}`;
const point = {
  fault_label: "Light out",
  key: "lights",
  kind: "pass_fail" as const,
  label: "Lights",
  severity: "high" as const,
};
const part = { criteria: [point], key: "one", title: "One" };
const inUse = { revision: 1, sections: [part], version: 3 };
const checklist = {
  description: "",
  draft: null,
  has_draft: false,
  id: ID,
  name: "Runway round",
  published: inUse,
  published_version: 3,
};
const plan = {
  active: true,
  assignee_user_id: "u2",
  close_minutes: 240,
  frequency: "daily" as const,
  grace_minutes: 60,
  id: "ipl_0123456789abcdef",
  location: "Runway",
  month_day: null,
  name: "Runway round, Runway",
  state_key: "dawn",
  template_id: ID,
  times: ["06:00"],
  weekdays: [],
};
const planForm = {
  close_minutes: "240",
  frequency: "daily",
  grace_minutes: "60",
  location: "Runway",
  request: KEY,
  time_0: "06:00",
};
/** Writes answer with this record; reads with what is there now. */
let now: object = checklist;
let plans: object[] = [];
const written = () =>
  request.mock.calls.map(([call]) => call).filter((c) => c.method !== "GET");

beforeEach(() => {
  now = checklist;
  plans = [];
  request.mockReset();
  request.mockImplementation(({ method, path }) => {
    if (method === "GET" && path === "/inspections/org/templates") {
      return { count: 1, data: [checklist] };
    }
    if (method === "GET" && path === "/inspections/org/plans") {
      return { count: plans.length, data: plans };
    }
    return now;
  });
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

describe("making a checklist", () => {
  it("makes a ready draft and opens it", async () => {
    const made = await makeChecklist("tok", "gaa", {
      request: KEY,
      starter: "apron",
    });
    expect(made).toMatchObject({
      kind: "ok",
      to: `/gaa/inspections/checklists/${ID}`,
    });
    expect(written()).toMatchObject([
      {
        body: { name: "Apron round" },
        key: KEY,
        path: "/inspections/org/templates",
      },
    ]);
  });

  it("makes no second one with the same name", async () => {
    await expect(
      makeChecklist("tok", "gaa", { request: KEY, starter: "runway" })
    ).resolves.toEqual({ kind: "conflict", message: NAME_TAKEN });
    expect(written()).toEqual([]);
  });

  it("says that it is made when it is sent again after a lost answer", async () => {
    const { sections } = STARTER_BODY.runway;
    const again = { request: KEY, starter: "runway" } as const;
    const draft = { revision: 1, sections, version: 1 };
    now = { ...checklist, draft, published: null, published_version: null };
    await expect(makeChecklist("tok", "gaa", again)).resolves.toMatchObject({
      kind: "ok",
      to: `/gaa/inspections/checklists/${ID}`,
    });
    // Somebody worked on it since, or it holds something else.
    now = { ...now, draft: { ...draft, revision: 2 } };
    await expect(makeChecklist("tok", "gaa", again)).resolves.toMatchObject({
      message: NAME_TAKEN,
    });
    now = { ...now, draft: { ...draft, sections: [part] } };
    await expect(makeChecklist("tok", "gaa", again)).resolves.toMatchObject({
      message: NAME_TAKEN,
    });
    const own = { ...again, name: "Runway round", starter: "own" } as const;
    await expect(
      makeChecklist("tok", "gaa", { ...own, label: "Lights", part: "One" })
    ).resolves.toMatchObject({ kind: "ok" });
    await expect(
      makeChecklist("tok", "gaa", { ...own, label: "Signs", part: "One" })
    ).resolves.toMatchObject({ message: NAME_TAKEN });
    expect(written()).toEqual([]);
  });

  it("leaves the whole airfield to FastAPI's own draft", async () => {
    await makeChecklist("tok", "gaa", { request: KEY, starter: "airfield" });
    expect(written()).toMatchObject([
      { key: KEY, path: "/inspections/org/templates/starters/daily-airfield" },
    ]);
  });
});

describe("changing a checklist", () => {
  const rename = (seen: string) =>
    CHECKLIST_CHANGES.part({ key: "one", request: KEY, seen, title: "Two" })(
      "tok",
      "gaa",
      ID
    );

  it("starts the next version from the one in use", async () => {
    await expect(rename(print("One"))).resolves.toMatchObject({
      kind: "ok",
      to: `/gaa/inspections/checklists/${ID}#part-one`,
    });
    expect(written()).toEqual([
      {
        body: {
          based_on: { revision: 1, version: 3 },
          sections: [{ ...part, title: "Two" }],
        },
        method: "PUT",
        path: `${AT}/draft`,
      },
    ]);
  });

  it("reads again when somebody saved another part in between", async () => {
    const other = { ...part, key: "two", title: "Other" };
    let first = true;
    request.mockImplementation(({ method }) => {
      if (method !== "PUT" || !first) return now;
      first = false;
      now = {
        ...checklist,
        draft: { ...inUse, sections: [part, other], version: 4 },
      };
      throw new OpsApiError(
        409,
        "Somebody else saved this checklist since you opened it"
      );
    });
    await expect(rename(print("One"))).resolves.toMatchObject({ kind: "ok" });
    expect(written()[1].body).toEqual({
      based_on: { revision: 1, version: 4 },
      sections: [{ ...part, title: "Two" }, other],
    });
  });

  it("stops, and says so, when it keeps losing the race", async () => {
    request.mockImplementation(({ method }) => {
      if (method !== "PUT") return now;
      throw new OpsApiError(
        409,
        "Somebody else saved this checklist since you opened it"
      );
    });
    await expect(rename(print("One"))).resolves.toMatchObject({
      kind: "conflict",
    });
    expect(written()).toHaveLength(3);
  });

  it("writes nothing over a change of somebody else", async () => {
    await expect(rename(print("Old"))).resolves.toEqual({
      kind: "conflict",
      message: CHECKLIST_CONFLICT,
    });
    expect(written()).toEqual([]);
  });

  it("keeps the points when only the name changes", async () => {
    const change = CHECKLIST_CHANGES.describe({
      description: undefined,
      name: "Runway",
      request: KEY,
      seen: describedAs(checklist),
    });
    await change("tok", "gaa", ID);
    expect(written()[0].body).toEqual({
      based_on: { revision: 1, version: 3 },
      description: "",
      name: "Runway",
      sections: [part],
    });
  });

  it("says that a new name is saved when it is sent again", async () => {
    const ready = {
      ...checklist,
      description: DRAFT_NOTE,
      draft: inUse,
      published: null,
      published_version: null,
    };
    const change = CHECKLIST_CHANGES.describe({
      description: "Ours",
      name: "Runway",
      request: KEY,
      seen: describedAs(ready),
    });
    now = { ...ready, description: `${DRAFT_NOTE} Ours`, name: "Runway" };
    await expect(change("tok", "gaa", ID)).resolves.toMatchObject({
      kind: "ok",
    });
    now = { ...ready, name: "Somebody else's" };
    await expect(change("tok", "gaa", ID)).resolves.toMatchObject({
      kind: "conflict",
    });
    expect(written()).toEqual([]);
  });

  it("says that a version is published when it is sent again", async () => {
    const input = CHECKLIST_STEPS.publish.parse({
      approved: "on",
      request: KEY,
      revision: "1",
      version: "3",
    });
    await expect(
      CHECKLIST_CHANGES.publish(input)("tok", "gaa", ID)
    ).resolves.toMatchObject({ kind: "ok" });
    expect(written()).toEqual([]);
  });

  it("keeps the words of a ready draft that nobody approved it", async () => {
    const ready = {
      ...checklist,
      description: DRAFT_NOTE,
      draft: inUse,
      published: null,
      published_version: null,
    };
    now = ready;
    const change = CHECKLIST_CHANGES.describe({
      description: "Ours",
      name: "Runway",
      request: KEY,
      seen: describedAs(ready),
    });
    await change("tok", "gaa", ID);
    expect(written()[0].body.description).toBe(`${DRAFT_NOTE} Ours`);
  });

  it("publishes what was read, after somebody ticked it", async () => {
    const form = { request: KEY, revision: "2", version: "4" };
    expect(CHECKLIST_STEPS.publish.safeParse(form).success).toBe(false);
    const input = CHECKLIST_STEPS.publish.parse({ ...form, approved: "on" });
    now = { ...checklist, draft: inUse };
    await expect(
      CHECKLIST_CHANGES.publish(input)("tok", "gaa", ID)
    ).resolves.toMatchObject({ kind: "ok" });
    expect(written()).toEqual([
      {
        body: { revision: 2, version: 4 },
        method: "POST",
        path: `${AT}/publish`,
      },
    ]);
  });

  it("does not publish a fault without a level", async () => {
    const open = { ...part, criteria: [{ ...point, severity: null }] };
    now = { ...checklist, draft: { ...inUse, sections: [open] } };
    const input = CHECKLIST_STEPS.publish.parse({
      approved: "on",
      request: KEY,
      revision: "1",
      version: "4",
    });
    await expect(
      CHECKLIST_CHANGES.publish(input)("tok", "gaa", ID)
    ).resolves.toEqual({
      kind: "failed",
      message: "Say how serious a fault is at: Lights",
    });
    expect(written()).toEqual([]);
  });
});

describe("a plan", () => {
  const input = newPlanSchema.parse({ ...planForm, template_id: ID });

  it("gets the name of its checklist and place", async () => {
    await expect(makePlan("tok", "gaa", input)).resolves.toMatchObject({
      kind: "ok",
      to: "/gaa/inspections/plans",
    });
    expect(written()).toMatchObject([
      { body: { name: "Runway round, Runway", template_id: ID }, key: KEY },
    ]);
  });

  it("is made once, also when it is sent again", async () => {
    const free = { ...plan, assignee_user_id: null };
    plans = [free];
    await expect(makePlan("tok", "gaa", input)).resolves.toMatchObject({
      kind: "ok",
      to: "/gaa/inspections/plans",
    });
    // FastAPI trims a long name that was cut at a space.
    const location = `${"a".repeat(105)} side`;
    const name = `Runway round, ${"a".repeat(105)}`;
    plans = [{ ...free, location, name }];
    await expect(
      makePlan("tok", "gaa", { ...input, plan: { ...input.plan, location } })
    ).resolves.toMatchObject({ kind: "ok" });
    const taken = { kind: "conflict", message: NAME_TAKEN };
    plans = [{ ...free, times: ["07:00"] }];
    await expect(makePlan("tok", "gaa", input)).resolves.toEqual(taken);
    plans = [{ ...plan, assignee_user_id: "u2" }];
    await expect(makePlan("tok", "gaa", input)).resolves.toEqual(taken);
    plans = [{ ...free, active: false }];
    await expect(makePlan("tok", "gaa", input)).resolves.toEqual(taken);
    expect(written()).toEqual([]);
  });

  it("leaves who has it when the list was not there, and refuses an old page", async () => {
    plans = [plan];
    const change = (seen: string) =>
      changePlan(
        "change",
        PLAN_STEPS.change.parse({ ...planForm, name: "Dawn", seen })
      )("tok", "gaa", plan.id);
    await expect(change(plan.state_key)).resolves.toMatchObject({
      kind: "ok",
    });
    expect(written()[0]).toMatchObject({
      body: { name: "Dawn", state_key: plan.state_key },
      method: "PATCH",
    });
    expect(written()[0].body).not.toHaveProperty("assignee_user_id");
    await expect(change("old")).resolves.toEqual({
      kind: "conflict",
      message: PLAN_CONFLICT,
    });
    expect(written()).toHaveLength(1);
  });

  it("is saved already when the same change is sent again", async () => {
    const change = changePlan(
      "change",
      PLAN_STEPS.change.parse({
        ...planForm,
        name: "Dawn",
        seen: plan.state_key,
      })
    );
    plans = [plan];
    await change("tok", "gaa", plan.id);
    const { body } = written()[0];
    plans = [{ ...plan, ...body, state_key: "saved" }];
    await expect(change("tok", "gaa", plan.id)).resolves.toMatchObject({
      kind: "ok",
    });
    expect(written()).toHaveLength(1);
    plans = [{ ...plan, ...body, location: "Apron", state_key: "apron" }];
    await expect(change("tok", "gaa", plan.id)).resolves.toMatchObject({
      kind: "conflict",
    });
  });

  it.each([
    ["", null],
    [KEY, KEY],
  ])("is given to whom the form names: %j", async (assignee, id) => {
    const form = { ...planForm, assignee, template_id: ID };
    await makePlan("tok", "gaa", newPlanSchema.parse(form));
    expect(written()[0].body.assignee_user_id).toBe(id);
  });

  it("pauses with one press", async () => {
    plans = [plan];
    await changePlan(
      "pause",
      PLAN_STEPS.pause.parse({ request: KEY, seen: plan.state_key })
    )("tok", "gaa", plan.id);
    expect(written()).toMatchObject([
      { body: { active: false, state_key: plan.state_key } },
    ]);
  });

  it("says what FastAPI said", async () => {
    request.mockRejectedValue(new OpsApiError(409, "At most 200 plans"));
    await expect(makePlan("tok", "gaa", input)).resolves.toEqual({
      kind: "conflict",
      message: "At most 200 plans",
    });
  });
});

describe("a refusal without scripts", () => {
  it("says that the typed text is gone, also for a wrong field", () => {
    expect(noticeFrom("invalid", "plan-new")?.text).toContain("not kept");
    expect(noticeFrom("ok", "plan-new")?.text).not.toContain("not kept");
  });
});

describe("the page of a form", () => {
  it.each([
    ["inspections/checklists", "/gaa/inspections/checklists"],
    [`inspections/checklists/${ID}/point`, `/gaa/inspections/checklists/${ID}`],
    ["inspections/plans", "/gaa/inspections/plans"],
    ["inspections/plans/ipl_1/pause", "/gaa/inspections/plans"],
    ["inspections/ins_1/answer", "/gaa/inspections/ins_1"],
  ])("is known for a notice and for sign-in: %s", (route, page) => {
    expect(inspectionFormPage("gaa", route)).toBe(page);
    expect(INSPECTION_PAGE.test(page)).toBe(true);
  });
});
