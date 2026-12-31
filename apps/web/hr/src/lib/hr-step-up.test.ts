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
import { confirmStepUp, parseStepUpCode, stepUpNotice } from "@/lib/hr-step-up";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_ = "http://localhost:8000/api/v1/auth/sessions/me/step-up";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const refusal = (status: number) =>
  HttpResponse.json({ detail: "No", errors: [] }, { status });

describe("confirmStepUp", () => {
  it.each(["view_pay", "other_admin"] as const)(
    "posts the code for %s with the bearer token",
    async (action) => {
      let body: unknown;
      let auth: string | null = null;
      server.use(
        http.post(URL_, async ({ request }) => {
          body = await request.json();
          auth = request.headers.get("authorization");
          return HttpResponse.json({
            step_up_verified_at: "2026-12-16T10:00:00Z",
            expires_at: "2026-12-16T10:10:00Z",
          });
        })
      );
      expect(await confirmStepUp("tok-1", "123456", action)).toBe("verified");
      expect(body).toEqual({ action, code: "123456" });
      expect(auth).toBe("Bearer tok-1");
    }
  );

  it.each([
    [400, "wrong-code"],
    [422, "malformed"],
    [429, "locked"],
    [403, "sign-in-again"],
  ])("maps %i to %s without reporting", async (status, expected) => {
    server.use(http.post(URL_, () => refusal(status)));
    expect(await confirmStepUp("t", "123456", "view_pay")).toBe(expected);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure by id only and answers failed", async () => {
    server.use(http.post(URL_, () => refusal(500)));
    expect(await confirmStepUp("t", "123456", "view_pay")).toBe("failed");
    expect(reportError).toHaveBeenCalledWith(expect.anything(), "hr-step-up");
  });
});

describe("parseStepUpCode and stepUpNotice", () => {
  it("accepts six digits with spaces and nothing else", () => {
    const data = (v: string) => {
      const d = new FormData();
      d.set("code", v);
      return d;
    };
    expect(parseStepUpCode(data(" 123 456 "))).toBe("123456");
    expect(parseStepUpCode(data("12345"))).toBeUndefined();
    expect(parseStepUpCode(data("1234567"))).toBeUndefined();
    expect(parseStepUpCode(new FormData())).toBeUndefined();
  });

  it("knows only its own notices", () => {
    expect(stepUpNotice("locked")).toBe("locked");
    expect(stepUpNotice(["wrong-code", "x"])).toBe("wrong-code");
    expect(stepUpNotice("verified")).toBeNull();
    expect(stepUpNotice("toString")).toBeNull();
    expect(stepUpNotice(undefined)).toBeNull();
  });
});
