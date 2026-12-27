import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const addLogComment = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ addLogComment }));

import { POST } from "./route";

const params = Promise.resolve({ org: "gaa", id: "e 1" });
const json = {
  "content-type": "application/json",
  origin: "https://ops.barrels.gd",
};

function post(body: BodyInit, headers: Record<string, string>) {
  return new Request(
    "https://ops.barrels.gd/api/org/gaa/log/entries/e%201/comment",
    {
      body,
      headers: { host: "ops.barrels.gd", ...headers },
      method: "POST",
    }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok", userId: "user-a" });
});

describe("POST .../log/entries/<id>/comment", () => {
  it("refuses another origin", async () => {
    const response = await POST(
      post("{}", { ...json, origin: "https://cap.barrels.gd" }),
      { params }
    );
    expect(response.status).toBe(403);
    expect(addLogComment).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    getSession.mockResolvedValue(null);
    expect((await POST(post("{}", json), { params })).status).toBe(401);
  });

  it("rejects empty text with 422", async () => {
    const response = await POST(
      post(JSON.stringify({ writer: "user-a", text: " " }), json),
      {
        params,
      }
    );
    expect(response.status).toBe(422);
    expect(addLogComment).not.toHaveBeenCalled();
  });

  it("adds the update to the entry in the path", async () => {
    addLogComment.mockResolvedValue({ kind: "ok", message: "Update added." });
    const response = await POST(
      post(JSON.stringify({ writer: "user-a", text: "Crew back" }), json),
      { params }
    );
    expect(response.status).toBe(201);
    expect(addLogComment).toHaveBeenCalledWith("tok", "gaa", "e 1", {
      text: "Crew back",
    });
  });

  it("passes a refusal on as 403", async () => {
    addLogComment.mockResolvedValue({ kind: "forbidden", message: "no" });
    expect(
      (
        await POST(
          post(JSON.stringify({ writer: "user-a", text: "x" }), json),
          { params }
        )
      ).status
    ).toBe(403);
  });

  it("sends a scripts-off post back to the entry page with a fixed code", async () => {
    addLogComment.mockResolvedValue({ kind: "ok", message: "x" });
    const response = await POST(
      post(new URLSearchParams({ writer: "user-a", text: "Crew back" }), {
        origin: "https://ops.barrels.gd",
      }),
      { params }
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/gaa/log/entries/e%201");
    expect(location.search).toBe("");
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.comment");
  });

  it("refuses an oversized body with 413", async () => {
    const response = await POST(
      post(
        JSON.stringify({ writer: "user-a", text: "y".repeat(70_000) }),
        json
      ),
      { params }
    );
    expect(response.status).toBe(413);
    expect(addLogComment).not.toHaveBeenCalled();
  });
});
