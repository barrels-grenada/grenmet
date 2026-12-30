// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RequestBodyLimitError } from "@barrelsgd/ui/lib/request-body-limit";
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
import { PHOTO_MAX_BYTES, photoBodyLimit } from "@/lib/photo-rules";
import { config } from "@/proxy";
import { GET } from "./[id]/route";
import { POST } from "./route";

const SITE = "https://ops.test";
const params = Promise.resolve({ id: "f1", org: "gaa" });

function send(headers: Record<string, string> = {}, body: BodyInit = "12345") {
  return POST(
    new Request(`${SITE}/api/photos/gaa?product=inspections`, {
      body,
      duplex: "half",
      headers: {
        "content-type": "image/jpeg",
        host: "ops.test",
        origin: SITE,
        "x-forwarded-proto": "https",
        "x-ops-writer": "u-me",
        ...headers,
      },
      method: "POST",
    } as RequestInit),
    { params }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  keepPhoto.mockResolvedValue("f1");
});

const ENTRY_LIMITS =
  /photoBodyLimit\(request, env\.OPS_SESSION_COOKIE_NAME\) \?\?\s+\(mayBeLarge\(request, env\.OPS_SESSION_COOKIE_NAME\)\s+\? largeFormBodyLimit\(request\)\s+: undefined\) \?\?\s+LIMIT/u;

describe("keeping a photo", () => {
  it("passes on the bytes, more than a form may have", async () => {
    const response = await send({}, "x".repeat(300_000));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ id: "f1" });
    const [, , photo] = keepPhoto.mock.calls[0] ?? [];
    expect(photo).toMatchObject({ product: "inspections", type: "image/jpeg" });
    expect(photo.bytes.byteLength).toBe(300_000);
  });

  it.each([
    ["from another site", { origin: "https://evil.test" }, 403],
    ["of a page somebody else opened", { "x-ops-writer": "u-a" }, 403],
    ["of a page that names nobody", { "x-ops-writer": "" }, 422],
    ["of another type", { "content-type": "image/svg+xml" }, 422],
  ])("refuses one %s before anything is asked", async (_, headers, status) => {
    expect((await send(headers)).status).toBe(status);
    expect(keepPhoto).not.toHaveBeenCalled();
  });

  it("takes one from the person who opened the page", async () => {
    expect((await send({ "x-ops-writer": "u-me" })).status).toBe(201);
  });

  it("stops at the limit, whatever size was declared", async () => {
    const large = "x".repeat(PHOTO_MAX_BYTES + 1);
    expect((await send({ "content-length": "5" }, large)).status).toBe(413);
    expect((await send({}, "")).status).toBe(422);
    expect(keepPhoto).not.toHaveBeenCalled();
  });

  it("says too large when the Worker entry stops the body", async () => {
    const body = new ReadableStream({
      pull: (controller) => controller.error(new RequestBodyLimitError(5)),
    });
    expect((await send({}, body)).status).toBe(413);
    expect(keepPhoto).not.toHaveBeenCalled();
  });

  it("gets room at the Worker entry only from this site with a session", () => {
    const ask = (path: string, headers: object = {}, method = "POST") =>
      photoBodyLimit(
        new Request(`${SITE}${path}`, {
          headers: {
            cookie: "a=1; ops_session=x",
            host: "ops.test",
            origin: SITE,
            ...headers,
          },
          method,
        })
      );
    expect(ask("/api/photos/gaa?product=inspections")).toBe(PHOTO_MAX_BYTES);
    expect(ask("/api/photos/gaa", { origin: "https://evil.test" })).toBeNull();
    expect(ask("/api/photos/gaa", { cookie: "not_ops_session=x" })).toBeNull();
    expect(ask("/api/photos/gaa", { host: "other.test" })).toBeNull();
    expect(ask("/api/photos/gaa/f1")).toBeNull();
    expect(ask("/api/org/gaa/incident")).toBeNull();
    expect(ask("/api/photos/gaa", {}, "PUT")).toBeNull();
    const entry = readFileSync(
      join(process.cwd(), "body-limit-worker.mjs"),
      "utf8"
    );
    expect(entry).toMatch(ENTRY_LIMITS);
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
