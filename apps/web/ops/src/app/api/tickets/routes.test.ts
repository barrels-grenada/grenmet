import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import { aTicket, ME, OTHER, REQUEST, TICKET } from "@/test/ticket-fixtures";
import { POST as step } from "./[id]/[step]/route";
import { POST as report } from "./new/route";

const ORIGIN = "https://ops.barrels.gd";
const PAGE = `/tickets/${TICKET}`;
const WORDS = "The printer <b>prints</b> nothing";

let answer: () => Response;
let writes: { body: unknown; call: string }[];

beforeEach(() => {
  answer = () => Response.json(aTicket());
  writes = [];
  getSession.mockResolvedValue({ accessToken: "tok", userId: ME });
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    writes.push({
      body: JSON.parse(String(init.body)),
      call: `${init.method} ${new URL(url).pathname.replace("/api/v1", "")}`,
    });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

function post(address: string, body: Record<string, string>, json = true) {
  const all = { writer: ME, ...body };
  return new Request(`${ORIGIN}${address}`, {
    body: json ? JSON.stringify(all) : new URLSearchParams(all),
    headers: {
      host: "ops.barrels.gd",
      origin: ORIGIN,
      ...(json ? { "content-type": "application/json" } : {}),
    },
    method: "POST",
  });
}

const send = (body: Record<string, string>, json = true) =>
  report(post("/api/tickets/new", body, json));
const take = (name: string, body: Record<string, string>, json = true) =>
  step(post(`/api/tickets/${TICKET}/${name}`, body, json), {
    params: Promise.resolve({ id: TICKET, step: name }),
  });
const refuse = (status: number, detail: string) => {
  answer = () => Response.json({ detail }, { status });
};

const FORM = {
  kind: "computers",
  place: " Check-in ",
  request: REQUEST,
  what: `${WORDS}\r\nsince noon`,
};

describe("report something", () => {
  it("sends the form once and opens the new ticket", async () => {
    const response = await send(FORM);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "ok", to: PAGE });
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=ok.ticket-new"
    );
    expect(writes).toEqual([
      {
        body: {
          kind: "computers",
          once: REQUEST,
          place: "Check-in",
          what: `${WORDS}\nsince noon`,
        },
        call: "POST /staff-tickets",
      },
    ]);
  });

  it("works without scripts", async () => {
    const response = await send(FORM, false);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${ORIGIN}${PAGE}`);
  });

  it.each([
    [{ ...FORM, kind: "" }, "Choose what it is about."],
    [{ ...FORM, place: " " }, "Say where it is."],
    [{ ...FORM, what: "" }, "Say in a few words what is wrong."],
    [{ ...FORM, request: "" }, "Reload the page and try again."],
  ])("asks for what is missing: %#", async (form, message) => {
    const response = await send(form);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ message });
    expect(writes).toEqual([]);
  });

  it("keeps the text of a refused form without scripts, as text", async () => {
    refuse(409, "Nobody handles this kind of ticket yet");
    const response = await send(FORM, false);
    const page = await response.text();
    expect(response.status).toBe(409);
    expect(page).toContain("Nobody looks after that kind of ticket");
    expect(page).toContain("The printer &lt;b&gt;prints&lt;/b&gt; nothing");
    expect(page).toContain('href="/tickets/new"');
  });

  it("does not say it was lost when nobody knows", async () => {
    refuse(503, "Down");
    expect(await (await send(FORM)).json()).toMatchObject({ kind: "unsure" });
    expect(await (await send(FORM, false)).text()).toContain(
      "Check whether this was saved"
    );
  });

  it("says when the first try is still being saved", async () => {
    refuse(409, "This form is still being saved. Try again in a moment.");
    expect(await (await send(FORM)).json()).toMatchObject({
      kind: "conflict",
      message: expect.stringContaining("first try is still being saved"),
    });
  });

  it("says when somebody sent too many", async () => {
    refuse(429, "Too many tickets in one hour. Try again later.");
    const response = await send(FORM);
    // A refusal is no fault: monitoring counts every 502.
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("many in the last hour"),
    });
  });
});

describe("the steps of a ticket", () => {
  const V = { version: "3" };
  it.each([
    ["assign", { ...V, person_id: OTHER }, { person_id: OTHER, version: 3 }],
    ["finish", { ...V, text: "New cable" }, { text: "New cable", version: 3 }],
    [
      "pass-on",
      { ...V, kind: "other", text: "" },
      { kind: "other", version: 3 },
    ],
    ["reopen", { ...V, text: "Again" }, { text: "Again", version: 3 }],
    ["withdraw", V, { version: 3 }],
  ])("%s says which version the person saw", async (name, form, body) => {
    const response = await take(name, form);
    expect(await response.json()).toMatchObject({ kind: "ok", to: PAGE });
    expect(writes).toEqual([
      { body, call: `POST /staff-tickets/${TICKET}/${name}` },
    ]);
  });

  it("sends a message once", async () => {
    await take("write", {
      kind: "computers",
      request: REQUEST,
      text: "Any\0 news?",
    });
    expect(writes).toEqual([
      {
        body: { kind: "computers", once: REQUEST, text: "Any news?" },
        call: `POST /staff-tickets/${TICKET}/messages`,
      },
    ]);
  });

  it("sends no message to another team than the page named", async () => {
    refuse(409, "The ticket went to another team");
    const form = { kind: "computers", request: REQUEST, text: "Any news?" };
    expect(await (await take("write", form)).json()).toMatchObject({
      kind: "conflict",
      message: expect.stringContaining("your message was not sent"),
    });
  });

  it("goes to the lists when the ticket is with the other team", async () => {
    answer = () => Response.json(null);
    expect(
      await (await take("pass-on", { ...V, kind: "other" })).json()
    ).toMatchObject({ gone: true, kind: "ok", to: "/tickets" });
  });

  it("says when somebody was first", async () => {
    refuse(409, "The ticket changed since you opened it. Read it again.");
    const response = await take("finish", { ...V, text: "New cable" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "conflict",
      message: expect.stringContaining("Somebody changed this ticket"),
    });
  });

  it.each([
    [403, "forbidden", 403],
    [404, "failed", 422],
    [422, "failed", 422],
  ])("says that nothing was saved after a %i", async (status, kind, ours) => {
    refuse(status, "No");
    const response = await take("withdraw", V);
    expect(response.status).toBe(ours);
    expect(await response.json()).toMatchObject({
      kind,
      message: expect.stringContaining("Nothing was saved"),
    });
  });

  it("knows no other step", async () => {
    expect((await take("delete", V)).status).toBe(404);
    expect((await take("toString", V)).status).toBe(404);
    expect(writes).toEqual([]);
  });
});
