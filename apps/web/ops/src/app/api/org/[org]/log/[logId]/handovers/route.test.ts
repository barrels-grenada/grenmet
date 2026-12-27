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
      expect(draftOf(response)).toBeNull();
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
