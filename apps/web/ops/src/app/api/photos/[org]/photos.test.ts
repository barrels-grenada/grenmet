// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const keepPhoto = vi.hoisted(() => vi.fn());
const readPhoto = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/photos", () => ({
  keepPhoto,
  PHOTO_PURPOSES: { inspections: "inspection-photo" },
  readPhoto,
}));

import { OpsApiError } from "@/lib/api";
import { config } from "@/proxy";
import { GET } from "./[id]/route";
import { POST } from "./route";

const SITE = "https://ops.test";
const params = Promise.resolve({ id: "f1", org: "gaa" });

function send(headers: Record<string, string> = {}, body = "12345") {
  return POST(
    new Request(`${SITE}/api/photos/gaa?product=inspections`, {
      body,
      headers: {
        "content-length": "5",
        "content-type": "image/jpeg",
        host: "ops.test",
        origin: SITE,
        "x-forwarded-proto": "https",
        ...headers,
      },
      method: "POST",
    }),
    { params }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
  keepPhoto.mockImplementation(async (_token, _slug, _photo, read) => {
    await read();
    return "f1";
  });
});

describe("keeping a photo", () => {
  it("passes on exactly the bytes that were declared", async () => {
    const response = await send();
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ id: "f1" });
    expect(keepPhoto.mock.calls[0]?.[2]).toEqual({
      product: "inspections",
      size: 5,
      type: "image/jpeg",
    });
  });

  it.each([
    ["from another site", { origin: "https://evil.test" }, 403],
    ["of another type", { "content-type": "image/svg+xml" }, 422],
    ["that is too large", { "content-length": "10485761" }, 413],
    ["without a size", { "content-length": "" }, 411],
  ])("refuses one %s before anything is asked", async (_, headers, status) => {
    expect((await send(headers)).status).toBe(status);
    expect(keepPhoto).not.toHaveBeenCalled();
  });

  it("never keeps more bytes than were declared", async () => {
    expect((await send({}, "123456")).status).toBe(502);
    expect((await send({}, "1234")).status).toBe(502);
  });

  it("needs a session, and says what the API said", async () => {
    keepPhoto.mockRejectedValue(new OpsApiError(503, "Not configured"));
    const refused = await send();
    expect(refused.status).toBe(503);
    await expect(refused.json()).resolves.toEqual({
      message: "Not configured",
    });
    getSession.mockResolvedValue(null);
    expect((await send()).status).toBe(401);
  });

  it("goes past the proxy, which would cut the body", () => {
    const [, matcher = ""] = config.matcher;
    const guarded = new RegExp(`^${matcher}$`, "u");
    expect(guarded.test("/api/photos/gaa")).toBe(false);
    expect(guarded.test("/api/org/gaa/inspections")).toBe(true);
  });
});

describe("reading a photo", () => {
  const read = () => GET(new Request(SITE), { params });

  it("is only ever an image, and never kept by the browser", async () => {
    readPhoto.mockResolvedValue(
      new Response("x", { headers: { "content-type": "image/png" } })
    );
    const response = await read();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    readPhoto.mockResolvedValue(
      new Response("x", { headers: { "content-type": "text/html" } })
    );
    expect((await read()).status).toBe(502);
  });

  it("passes on that the person may not see it", async () => {
    readPhoto.mockRejectedValue(new OpsApiError(404));
    expect((await read()).status).toBe(404);
  });
});
