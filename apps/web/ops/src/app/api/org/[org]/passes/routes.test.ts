import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import { POST as budgetStep } from "../budget/[id]/[step]/route";
import { POST as budgetRegister } from "../budget/register/[step]/route";
import { POST as keyStep } from "../keys/[id]/[step]/route";
import { POST as vehicleStep } from "../vehicles/[id]/[step]/route";
import { POST as passStep } from "./[id]/[step]/route";
import { POST as saveLevel } from "./levels/route";
import { POST as apply } from "./route";

const ORIGIN = "https://ops.barrels.gd";
const ID = "00000000-0000-4000-8000-0000000000aa";
const BLOCK = "00000000-0000-4000-8000-0000000000bb";
const at = "2026-12-20T12:00:00Z";
const LEVELS = [
  { code: "apron", enabled: true, label: "Apron", max_months: 12 },
];

/** The writes that reached FastAPI. */
let writes: { body: unknown; call: string }[];
let answer: () => Response;

beforeEach(() => {
  writes = [];
  answer = () => Response.json({ detail: "The card is out." }, { status: 409 });
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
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
    if (init.method === "GET") return Response.json(LEVELS);
    writes.push({
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      call: `${init.method} ${path}`,
    });
    return answer();
  });
});

afterEach(() => vi.unstubAllGlobals());

const request = (path: string, body: Record<string, string>) =>
  new Request(`${ORIGIN}/api/org/gaa/${path}`, {
    body: new URLSearchParams(body),
    headers: { host: "ops.barrels.gd", origin: ORIGIN },
    method: "POST",
  });

type Step = typeof passStep;
const send = (
  post: Step,
  part: string,
  step: string,
  body: Record<string, string>
) =>
  post(request(`${part}/${ID}/${step}`, body), {
    params: Promise.resolve({ id: ID, org: "gaa", step }),
  });
const org = { params: Promise.resolve({ org: "gaa" }) };

/** A refused plain post keeps the words, says why and sets no cookie. */
async function keeps(response: Response, back: string, ...words: string[]) {
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  const html = await response.text();
  for (const word of [`href="${back}"`, ...words]) {
    expect(html).toContain(word);
  }
}

describe("a step with scripts off", () => {
  it("reaches FastAPI and leads back to the record", async () => {
    answer = () => new Response(null, { status: 500 });
    await send(passStep, "passes", "revoke", { reason: "Lent the card" });
    expect(writes).toEqual([
      {
        body: { reason: "Lent the card" },
        call: `POST /passes/org/applications/${ID}/revoke`,
      },
    ]);
  });

  it("gives back the reason and the sentence of FastAPI", async () => {
    const response = await send(passStep, "passes", "revoke", {
      reason: "Lent <the> card",
    });
    expect(response.status).toBe(409);
    await keeps(
      response,
      `/gaa/passes/${ID}`,
      "The card is out.",
      "Lent &lt;the&gt; card"
    );
  });

  it("gives back the answers of a vehicle check", async () => {
    const response = await send(vehicleStep, "vehicles", "check", {
      "answer.brakes": "fault",
      "answer.lights": "",
      "label.lights": "Lights and horn",
      list_version: "1",
      "remark.brakes": "Pulls to the left",
      "remark.lights": "",
      release_id: BLOCK,
      request: ID,
    });
    expect(response.status).toBe(422);
    expect(writes).toEqual([]);
    await keeps(
      response,
      `/gaa/vehicles/${ID}/check`,
      "Not answered yet: Lights and horn.",
      "Answer: brakes",
      "Pulls to the left"
    );
  });

  it("gives back what was typed about a lost key", async () => {
    const response = await send(keyStep, "keys", "lost", {
      note: "Left on the bus",
    });
    await keeps(response, `/gaa/keys/${ID}`, "Left on the bus");
  });

  it("knows no step that is not in the table", async () => {
    const response = await send(passStep, "passes", "approve-all", {});
    expect(response.status).toBe(404);
    expect(writes).toEqual([]);
  });
});

describe("a refused renewal with scripts off", () => {
  const form = { action: "renewal", applicant_name: "Ada", previous_id: ID };

  it("leads back to the renewal of the same pass", async () => {
    const response = await apply(request("passes", form), org);
    expect(response.status).toBe(422);
    await keeps(
      response,
      `/gaa/passes/apply?about=${ID}&amp;for=renewal`,
      "Ada"
    );
  });

  it("puts nothing in the address that is not an id", async () => {
    const response = await apply(
      request("passes", { ...form, previous_id: "x&next=//evil" }),
      org
    );
    await keeps(response, "/gaa/passes/apply");
  });
});

describe("a budget request with scripts off", () => {
  it("gives back the reason that was typed when the step is not chosen", async () => {
    const response = await send(budgetStep, "budget", "return", {
      note: "One is enough",
    });
    expect(response.status).toBe(422);
    await keeps(response, `/gaa/budget/${ID}`, "One is enough");
    const unknown = await send(budgetStep, "budget", "pay", {});
    expect(unknown.status).toBe(404);
  });

  it("leads back to the form that has no request yet", async () => {
    const register = (step: string, body: Record<string, string>) =>
      budgetRegister(request(`budget/register/${step}`, body), {
        params: Promise.resolve({ org: "gaa", step }),
      });
    const asked = await register("ask", { item: "Printer", request: ID });
    expect(asked.status).toBe(422);
    await keeps(asked, "/gaa/budget/new", "Printer");
    const named = await register("deputy", { replaces: "", user_id: "" });
    expect(named.status).toBe(422);
    await keeps(named, "/gaa/budget/deputy", "Choose the deputy");
    expect((await register("pay", {})).status).toBe(404);
    expect(writes).toEqual([]);
  });
});

describe("a new access level", () => {
  const level = (label: string) =>
    saveLevel(request("passes/levels", { label, max_months: "12" }), org);

  it("does not change a level that has the name already", async () => {
    const response = await level("Apron!");
    expect(response.status).toBe(409);
    expect(writes).toEqual([]);
  });

  it("is saved with how the page showed it", async () => {
    await saveLevel(
      request("passes/levels", {
        code: "apron",
        enabled: "on",
        label: "Apron side",
        max_months: "12",
        "shown.enabled": "on",
        "shown.label": "Apron",
        "shown.max_months": "12",
      }),
      org
    );
    expect(writes).toMatchObject([
      { body: { label: "Apron side", replaces: LEVELS[0] } },
    ]);
  });

  it("gets its own code when only the digit differs", async () => {
    await level("2 Apron");
    expect(writes).toMatchObject([
      { body: { code: "level-2-apron", enabled: true, label: "2 Apron" } },
    ]);
  });
});
