import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import type { Write } from "@/test/plain-post";
import { ID, keeps, request, send, stubFastApi } from "@/test/plain-post";
import { POST as passStep } from "./[id]/[step]/route";
import { POST as publish } from "./conditions/route";
import { POST as saveLevel } from "./levels/route";
import { POST as apply } from "./route";
import { POST as takeBackVisitor } from "./visitors/[id]/route";

const LEVELS = [
  { code: "apron", enabled: true, label: "Apron", max_months: 12 },
];
const org = { params: Promise.resolve({ org: "gaa" }) };

let writes: Write[];

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  writes = stubFastApi(undefined, LEVELS);
});

afterEach(() => vi.unstubAllGlobals());

it("returns to the selected page after recording a visitor pass return", async () => {
  const at = "2026-12-24T12:00:00Z";
  writes = stubFastApi(() =>
    Response.json({
      company: "Example Handling",
      escort: "Example Escort",
      host: "Example Host",
      id: ID,
      issued_at: at,
      returned_at: at,
      valid_until: at,
      visitor: "Example Visitor",
    })
  );
  const response = await takeBackVisitor(
    request(`passes/visitors/${ID}?page=2`, {}),
    {
      params: Promise.resolve({ id: ID, org: "gaa" }),
    }
  );
  expect(writes).toEqual([
    { body: undefined, call: `POST /passes/org/visitors/${ID}/return` },
  ]);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    "https://ops.barrels.gd/gaa/passes/visitors?page=2"
  );
});

describe("a step with scripts off", () => {
  it("reaches FastAPI and leads back to the record", async () => {
    writes = stubFastApi(() => new Response(null, { status: 500 }));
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

it("keeps the Conditions label on a refused pass form", async () => {
  const response = await publish(
    request("passes/conditions", { replaces: "", text: "Test terms" }),
    org
  );
  await keeps(response, "/gaa/passes/settings", "Conditions", "Test terms");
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
