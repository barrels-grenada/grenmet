import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
const api = vi.hoisted(() => ({ getAlertXml: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/api", () => api);
vi.mock("@/lib/report-error", () => report);

import { GET } from "./route";

const ID = "11111111-2222-4333-8444-555555555555";
const XML = '<?xml version="1.0"?><alert><status>Exercise</status></alert>';

function call(id = ID) {
  return GET(new Request("https://cap.example.test/x"), {
    params: Promise.resolve({ id }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.getDeskGate.mockResolvedValue(staffGate());
  api.getAlertXml.mockResolvedValue(new Response(XML));
});

describe("GET /desk/alerts/[id]/xml", () => {
  it("streams the XML privately with the staff token", async () => {
    const response = await call();
    expect(api.getAlertXml).toHaveBeenCalledWith("token-test", ID);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/xml; charset=utf-8"
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toBe(XML);
  });

  it("refuses a signed-out visitor without calling the API", async () => {
    gate.getDeskGate.mockResolvedValue({ status: "signed-out" });
    expect((await call()).status).toBe(401);
    expect(api.getAlertXml).not.toHaveBeenCalled();
  });

  it("rejects an id that is not a UUID", async () => {
    expect((await call("../settings")).status).toBe(404);
    expect(api.getAlertXml).not.toHaveBeenCalled();
  });

  it("passes the API's 404 and 403 on", async () => {
    api.getAlertXml.mockRejectedValue(new AuthApiError(404, "Not found"));
    expect((await call()).status).toBe(404);
    api.getAlertXml.mockRejectedValue(new AuthApiError(403, "Forbidden"));
    expect((await call()).status).toBe(403);
  });

  it("reports an unreachable API as 502", async () => {
    api.getAlertXml.mockRejectedValue(new Error("down"));
    expect((await call()).status).toBe(502);
    expect(report.reportError).toHaveBeenCalled();
  });
});
