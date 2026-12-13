import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { loadMySignature } from "@/lib/hr-my-signature";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_SIGNATURE = "http://localhost:8000/api/v1/hr/signature/me";
const IMAGE = "data:image/png;base64,iVBORw0KGgo=";
const SAVED = {
  version: "55555555-5555-4555-8555-555555555555",
  image_data_url: IMAGE,
  updated_at: "2026-12-01T10:00:00Z",
};

const server = setupServer();
let seen: Request[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  seen = [];
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function reply(response: () => Response) {
  server.use(
    http.get(URL_SIGNATURE, ({ request }) => {
      seen.push(request);
      return response();
    })
  );
}

describe("loadMySignature", () => {
  it("reads the caller's own signature with their token", async () => {
    reply(() => HttpResponse.json(SAVED));
    expect(await loadMySignature("tok-1")).toEqual({
      ok: true,
      signature: SAVED,
    });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("returns no signature when none is saved, without reporting", async () => {
    reply(() => HttpResponse.json(null));
    expect(await loadMySignature("tok-1")).toEqual({
      ok: true,
      signature: null,
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a failure without the image", async () => {
    reply(() =>
      HttpResponse.json(
        { detail: "Down", code: "x", errors: [] },
        { status: 500 }
      )
    );
    expect(await loadMySignature("tok-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-my-signature"
    );
  });

  it("treats a malformed answer as unavailable, never as no signature", async () => {
    reply(() => HttpResponse.json({ version: "x", image_data_url: IMAGE }));
    expect(await loadMySignature("tok-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(JSON.stringify(vi.mocked(reportError).mock.calls)).not.toContain(
      IMAGE
    );
  });
});
