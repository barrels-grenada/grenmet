// @vitest-environment node
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async (_token: string, slug: string) =>
    slug === "gaa"
      ? { organisation: { id: "org-1", slug: "gaa" }, state: "granted" }
      : { state: "not-granted" }
  ),
}));
vi.mock("@/lib/hr-payroll-period", () => ({ loadPayPeriod: vi.fn() }));

const PERIOD = "33333333-3333-4333-8333-333333333333";
const HOST = "http://localhost:3016";
const asked = vi.fn();
let reply: () => Response;
const server = setupServer(
  http.post(
    `http://localhost:8000/api/v1/hr/payroll/periods/${PERIOD}/:file`,
    ({ params, request }) => {
      asked(params.file, request.headers.get("authorization"));
      return reply();
    }
  )
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  asked.mockClear();
  reply = () =>
    new HttpResponse("name,net\r\nA,1.00\r\n", {
      headers: { "Content-Type": "text/csv" },
    });
  vi.mocked(loadPayPeriod).mockResolvedValue({
    detail: { period: { start_date: "2027-01-01" } },
    ok: true,
  } as never);
});
afterEach(() => vi.mocked(reportError).mockClear());
afterAll(() => server.close());

function press(
  file: string,
  more: { account?: string; origin?: string; slug?: string } = {}
) {
  const { account = "me", origin = HOST, slug = "gaa" } = more;
  return POST(
    new NextRequest(`${HOST}/x`, {
      body: new URLSearchParams({ page_account: account }),
      headers: { host: "localhost:3016", origin },
      method: "POST",
    }),
    { params: Promise.resolve({ file, orgSlug: slug, periodId: PERIOD }) }
  );
}

const PAGE = `/gaa/payroll/${PERIOD}`;

describe("a pay file", () => {
  it.each([
    ["hours", "export.csv", "pay-inputs"],
    ["bank", "bank-transfer.csv", "bank-transfer"],
    ["journal", "gl-journal.csv", "gl-journal"],
  ])("%s comes as a file that is not kept", async (file, address, name) => {
    const response = await press(file);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("name,net\r\nA,1.00\r\n");
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="${name}-gaa-2027-01-01.csv"`
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(asked).toHaveBeenCalledExactlyOnceWith(address, "Bearer tok-1");
  });

  it("makes nothing for another site, person, organisation or name", async () => {
    expect(
      (await press("bank", { origin: "https://evil.example" })).status
    ).toBe(403);
    const where = async (response: Promise<Response>) =>
      (await response).headers.get("location");
    expect(await where(press("bank", { account: "other" }))).toBe(
      `${PAGE}/pay?file=account`
    );
    expect(await where(press("hours", { slug: "else" }))).toBe(
      `/else/payroll/${PERIOD}?file=refused`
    );
    expect(await where(press("toString"))).toBe(`${PAGE}/pay?file=refused`);
    vi.mocked(loadPayPeriod).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    expect(await where(press("bank"))).toBe(`${PAGE}/pay?file=refused`);
    vi.mocked(getSession).mockResolvedValueOnce(null);
    expect(await where(press("hours"))).toBe(`${PAGE}?file=account`);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    [403, "step_up_required", "Confirm", "confirm", 0],
    [403, "forbidden", "Set up two-step verification", "sign-in", 0],
    [403, "forbidden", "No", "refused", 0],
    [409, "conflict", "Approve the period for issue first", "refused", 0],
    [500, "x", "secret", "unavailable", 1],
  ])(
    "comes back with the reason for %i %s %s",
    async (status, code, detail, reason, reports) => {
      reply = () => HttpResponse.json({ code, detail, errors: [] }, { status });
      const response = await press("bank");
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(
        `${PAGE}/pay?file=${reason}`
      );
      expect(reportError).toHaveBeenCalledTimes(reports);
    }
  );

  it("makes nothing from a saved address", async () => {
    const response = await GET(new NextRequest(`${HOST}/x`), {
      params: Promise.resolve({
        file: "bank",
        orgSlug: "gaa",
        periodId: PERIOD,
      }),
    });
    expect(response.headers.get("location")).toBe(`${PAGE}/pay?file=again`);
    expect(asked).not.toHaveBeenCalled();
  });
});
