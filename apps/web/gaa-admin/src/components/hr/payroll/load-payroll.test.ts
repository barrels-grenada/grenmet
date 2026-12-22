import { ResponseError } from "@barrelsgd/api-client";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readSessionCookie } from "@/lib/server-session";
import {
  loadEffectiveAccess,
  loadOrganisations,
  loadPayroll,
  payrollSecurityUrl,
} from "./load-payroll";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://api.example",
  getAuthApiPrefix: () => "/api/v1",
  getAuthAppUrl: () => "https://auth.example/signin",
}));
vi.mock("@/lib/server-session", () => ({
  readSessionCookie: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(async () => ({
    access_token: "synthetic-token",
  })),
}));

const ORGANISATIONS = "http://api.example/api/v1/hr/organisations";
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.resetHandlers();
  vi.mocked(readSessionCookie).mockResolvedValue("synthetic-session");
});
afterAll(() => server.close());

function refuse(status: number, body: Record<string, string>) {
  server.use(
    http.get(ORGANISATIONS, () => HttpResponse.json(body, { status }))
  );
}

describe("loadPayroll", () => {
  it("returns the data, read with the person's own token", async () => {
    let authorization: string | null = null;
    server.use(
      http.get(ORGANISATIONS, ({ request }) => {
        authorization = request.headers.get("authorization");
        return HttpResponse.json([{ id: "o1", code: "O1", name: "Synthetic" }]);
      })
    );
    expect(await loadOrganisations()).toEqual({
      state: "ready",
      data: [{ id: "o1", code: "O1", name: "Synthetic" }],
    });
    expect(authorization).toBe("Bearer synthetic-token");
  });

  it.each([
    [403, { detail: "Missing permission" }, "forbidden"],
    [403, { detail: "Code needed", code: "step_up_required" }, "step_up"],
    [
      403,
      { detail: "Sign in again with your authenticator or recovery code" },
      "mfa",
    ],
    [404, { detail: "Not found" }, "not_found"],
  ])("turns a %i refusal %o into the %s state", async (status, body, state) => {
    refuse(status, body);
    expect(await loadOrganisations()).toEqual({ state });
  });

  it("throws on a server failure instead of showing an empty screen", async () => {
    refuse(500, { detail: "boom" });
    await expect(loadOrganisations()).rejects.toBeInstanceOf(ResponseError);
  });

  it("does not run the read at all without a session", async () => {
    vi.mocked(readSessionCookie).mockResolvedValue(null);
    const work = vi.fn();
    await expect(loadPayroll(work)).rejects.toThrow("Sign in to view payroll");
    expect(work).not.toHaveBeenCalled();
  });
});

describe("loadEffectiveAccess", () => {
  it("grants organisation actions only from organisation-wide keys", async () => {
    server.use(
      http.get("http://api.example/api/v1/auth/access/me", () =>
        HttpResponse.json({
          permission_keys: [
            "hr.payroll.read.self",
            "hr.payroll.read.amounts",
            "hr.payroll.approve",
          ],
          all_scope_permission_keys: ["hr.payroll.approve"],
        })
      )
    );
    const { access } = await loadEffectiveAccess();
    expect(access).toMatchObject({
      canApprove: true,
      canReadAmounts: false,
      canReadSelf: true,
    });
  });
});

describe("payrollSecurityUrl", () => {
  it("points at the security page of the auth site", () => {
    expect(payrollSecurityUrl()).toBe("https://auth.example/security");
  });
});
