import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ body, method, url }) =>
      Response.json(
        await request({
          body: body === undefined ? undefined : JSON.parse(String(body)),
          method,
          path: new URL(url).pathname.replace("/api/v1", ""),
        })
      ),
  });
  const orgRequest: typeof actual.orgRequest = async (
    _token,
    _organisation,
    _parser,
    operation
  ) => (await operation(client)) as never;
  return { ...actual, orgRequest };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  return { ...actual, membershipFor };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import { startInspection } from "@/lib/inspections/data";
import { startInspectionSchema } from "@/lib/inspections/inputs";
import { INSPECTION_PAGE, inspectionFormPage } from "@/lib/inspections/pages";
import { flashValue, noticeFromFlash } from "@/lib/notice";

const KEY = "00000000-0000-4000-8000-0000000000aa";
const TEMPLATE = "itp_0123456789abcdef";
const start = (extra: object = {}) =>
  startInspectionSchema.parse({
    request: KEY,
    template: `${TEMPLATE}.3`,
    ...extra,
  });

beforeEach(() => {
  request.mockReset();
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

describe("starting an inspection", () => {
  it("sends the version that was shown, under the form's own key", async () => {
    request.mockResolvedValue({ id: "ins_1" });
    const outcome = await startInspection(
      "tok",
      "gaa",
      start({ due_at: "", location: " Apron ", plan_id: "" })
    );
    expect(request).toHaveBeenCalledWith({
      body: {
        client_key: KEY,
        location: "Apron",
        template_id: TEMPLATE,
        template_version: 3,
      },
      method: "POST",
      path: "/inspections/org/inspections",
    });
    expect(outcome).toMatchObject({ kind: "ok", to: "/gaa/inspections/ins_1" });
  });

  it("says so when somebody else started it first", async () => {
    request.mockRejectedValue(new OpsApiError(409, ""));
    await expect(startInspection("tok", "gaa", start())).resolves.toMatchObject(
      { kind: "conflict" }
    );
  });

  it("needs a checklist", () => {
    expect(startInspectionSchema.safeParse({ request: KEY }).success).toBe(
      false
    );
  });
});

describe("the pages of a form", () => {
  it("are known for a notice and for sign-in", () => {
    expect(inspectionFormPage("gaa", "inspections")).toBe("/gaa/inspections");
    expect(inspectionFormPage("gaa", "other")).toBeNull();
    expect(INSPECTION_PAGE.test("/gaa/inspections/ins_1")).toBe(true);
    expect(INSPECTION_PAGE.test("/gaa/inspections/ins_1/x")).toBe(false);
    expect(noticeFromFlash(flashValue("ok", "inspection-start"))).toMatchObject(
      { good: true }
    );
  });
});
