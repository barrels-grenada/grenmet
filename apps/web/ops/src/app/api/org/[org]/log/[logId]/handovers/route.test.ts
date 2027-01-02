import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const handOver = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/handover", () => ({ handOver }));

import { draftFor } from "@/lib/draft";
import { POST } from "./route";

const params = Promise.resolve({ org: "gaa", logId: "olg_1" });
const ORIGIN = "https://ops.barrels.gd";
const fields = { from: "2026-12-21T06:00", to: "2026-12-21T18:00" };

function form(body: Record<string, string>, origin = ORIGIN) {
  return new Request(`${ORIGIN}/api/org/gaa/log/olg_1/handovers`, {
    body: new URLSearchParams({ writer: "user-a", ...body }),
    headers: { host: "ops.barrels.gd", origin },
    method: "POST",
  });
}

const draftOf = (response: Awaited<ReturnType<typeof POST>>, by = "user-a") =>
  draftFor((name) => response.cookies.get(name)?.value, {
    about: "olg_1",
    by,
  });

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok", userId: "user-a" });
  handOver.mockResolvedValue({ kind: "ok", message: "Handover made." });
});

describe("POST .../log/<logId>/handovers", () => {
  it("refuses another origin", async () => {
    const response = await POST(form(fields, "https://cap.barrels.gd"), {
      params,
    });
    expect(response.status).toBe(403);
    expect(handOver).not.toHaveBeenCalled();
  });

  it("hands over the log in the path and goes back to its page", async () => {
    const response = await POST(form({ ...fields, note: "Quiet" }), {
      params,
    });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/gaa/log/handovers");
    expect(location.search).toBe("?log=olg_1");
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.entry");
    expect(handOver).toHaveBeenCalledWith("tok", "gaa", "olg_1", {
      from: "2026-12-21T06:00:00-04:00",
      to: "2026-12-21T18:00:00-04:00",
      note: "Quiet",
    });
    expect(draftOf(response)).toBeNull();
    expect(response.cookies.get("ops_draft_at")).toMatchObject({
      maxAge: 0,
      value: "",
    });
  });

  it("keeps both times and the note after an API 401", async () => {
    handOver.mockResolvedValue({ kind: "signed-out" });
    const typed = { ...fields, note: "Check gate 2\r\nCall back" };
    const response = await POST(form(typed), { params });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/gaa/log/handovers");
    expect(response.cookies.get("ops_lost.gaa.log.handovers")).toMatchObject({
      value: "signed-out.post",
      path: "/",
    });
    expect(draftOf(response)).toMatchObject({
      fields: typed,
      reason: "Your session ended. Sign in again.",
    });
    expect(draftOf(response, "user-b")).toBeNull();
  });

  it("keeps the typed note and gives the API's reason when refused", async () => {
    handOver.mockResolvedValue({
      kind: "conflict",
      message:
        "This shift already has a handover. Open it, or withdraw it first.",
    });
    const note = "Fenêtre cassée à la porte 2.\r\n".repeat(60);
    const response = await POST(form({ ...fields, note }), { params });
    expect(draftOf(response)).toEqual({
      about: "olg_1",
      by: "user-a",
      reason:
        "This shift already has a handover. Open it, or withdraw it first.",
      fields: { ...fields, note },
    });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/gaa/log/handovers");
  });

  it("keeps no words of somebody else, or of nobody known", async () => {
    for (const writer of ["user-b", ""]) {
      const response = await POST(form({ ...fields, note: "Theirs", writer }), {
        params,
      });
      expect(response.status).toBe(303);
      expect(response.cookies.get("ops_draft0")).toBeUndefined();
    }
    expect(handOver).not.toHaveBeenCalled();
  });

  it("shows a kept note only to the person who typed it", async () => {
    handOver.mockResolvedValue({ kind: "conflict", message: "Taken." });
    const response = await POST(form({ ...fields, note: "Mine" }), { params });
    expect(draftOf(response, "user-b")).toBeNull();
    // The same person, back within five minutes, still has their text.
    expect(draftOf(response)?.fields.note).toBe("Mine");
    expect(response.cookies.get("ops_draft0")?.maxAge).toBe(300);
    expect(response.cookies.get("ops_draft_at")?.value).toBe(
      "/gaa/log/handovers"
    );
  });

  it("keeps only the start, the end and the note", async () => {
    handOver.mockResolvedValue({ kind: "conflict", message: "Taken." });
    const response = await POST(
      form({ ...fields, note: "Mine", password: "not-a-field" }),
      { params }
    );
    expect(Object.keys(draftOf(response)?.fields ?? {}).sort()).toEqual([
      "from",
      "note",
      "to",
    ]);
  });

  it("counts a line break once, as the API does", async () => {
    const note = `${"a".repeat(999)}\r\n${"b".repeat(1000)}`;
    await POST(form({ ...fields, note }), { params });
    expect(handOver).toHaveBeenCalled();
  });

  it("keeps a note that is too long, and says so", async () => {
    const note = "x".repeat(2001);
    const response = await POST(form({ ...fields, note }), { params });
    expect(handOver).not.toHaveBeenCalled();
    expect(draftOf(response)).toMatchObject({
      reason: "Keep the note to 2000 characters.",
      fields: { note },
    });
  });
});

function enhanced(body: Record<string, string>) {
  return new Request(`${ORIGIN}/api/org/gaa/log/olg_1/handovers`, {
    body: JSON.stringify({ writer: "user-a", ...body }),
    headers: {
      "content-type": "application/json",
      host: "ops.barrels.gd",
      origin: ORIGIN,
    },
    method: "POST",
  });
}

describe("handover replies", () => {
  const back = "/gaa/log/handovers?log=olg_1";
  const path = "/gaa/log/handovers";
  const note = "Example note";

  it.each([
    ["plain", form],
    ["enhanced", enhanced],
  ] as const)(
    "sends a page flash and expires the draft after a %s save",
    async (mode, post) => {
      const reply = await POST(post({ ...fields, note }), { params });
      if (mode === "enhanced") {
        expect(reply.status).toBe(201);
        expect(await reply.json()).toMatchObject({ kind: "ok", to: back });
      } else {
        expect(reply.status).toBe(303);
        expect(reply.headers.get("location")).toBe(ORIGIN + back);
      }
      expect(reply.cookies.get("ops_flash")).toMatchObject({
        httpOnly: true,
        path,
        value: "ok.entry",
      });
      expect(reply.cookies.get("ops_draft0")).toMatchObject({
        maxAge: 0,
        path,
        value: "",
      });
      expect(reply.cookies.get("ops_draft_at")).toMatchObject({
        maxAge: 0,
        path: "/",
        value: "",
      });
    }
  );

  it("uses the action's destination with a flash for that page", async () => {
    const to = "/gaa/log/handovers/example?read=1#detail";
    handOver.mockResolvedValue({ kind: "ok", message: "Handover made.", to });
    const reply = await POST(enhanced({ ...fields, note }), { params });
    expect(await reply.json()).toMatchObject({ to });
    expect(reply.cookies.get("ops_flash")).toMatchObject({
      path: "/gaa/log/handovers/example",
    });
    expect(reply.cookies.get("ops_draft0")).toMatchObject({
      maxAge: 0,
      path,
      value: "",
    });
  });

  it("answers an enhanced refusal in place with no flash or draft cookies", async () => {
    handOver.mockResolvedValue({
      kind: "conflict",
      message: "This shift already has a handover.",
    });
    const reply = await POST(enhanced({ ...fields, note }), { params });
    expect(reply.status).toBe(409);
    expect(await reply.json()).toEqual({
      kind: "conflict",
      message: "This shift already has a handover.",
    });
    expect(reply.cookies.getAll()).toEqual([]);
  });

  it("returns a plain refusal with its flash and account-bound draft", async () => {
    handOver.mockResolvedValue({
      kind: "conflict",
      message: "This shift already has a handover.",
    });
    const reply = await POST(form({ ...fields, note }), { params });
    expect(reply.headers.get("location")).toBe(ORIGIN + back);
    expect(reply.cookies.get("ops_flash")).toMatchObject({
      path,
      value: "conflict.entry",
    });
    expect(reply.cookies.get("ops_draft0")).toMatchObject({
      httpOnly: true,
      path,
      secure: true,
    });
    expect(reply.cookies.get("ops_draft_at")).toMatchObject({
      path: "/",
      value: path,
    });
    expect(draftOf(reply)?.fields.note).toBe(note);
    expect(draftOf(reply, "user-b")).toBeNull();
  });
});
