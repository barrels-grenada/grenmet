import { ResponseError } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED } from "./action-result";

const resolveOrgContext = vi.fn();
const reportError = vi.fn();
const createScanJob = vi.fn();

vi.mock("./org-context", () => ({
  resolveOrgContext: () => resolveOrgContext(),
}));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock("@/lib/api", () => ({ apiOptions: () => ({}) }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  eventsOrgCreateScanJob: (...a: unknown[]) => createScanJob(...a),
}));

const { openScan } = await import("./scan-actions");
const { SCAN_FORBIDDEN } = await import("./scan-messages");

const LISTING = "22222222-2222-4222-8222-222222222222";
const ORG = "org-harbour-01";
const LINK =
  "https://scan.example.test/open#grant=grant-token-for-tests-0123456789";

function refused(status: number, data: unknown = {}) {
  return new ResponseError({
    data,
    status,
    statusText: "",
    response: new Response(null, { status }),
  } as never);
}

/** The generated call returns an unwrappable; the action calls `.unwrap()`. */
function answers(value: unknown) {
  createScanJob.mockReturnValue({ unwrap: () => Promise.resolve(value) });
}
function fails(error: unknown) {
  createScanJob.mockReturnValue({ unwrap: () => Promise.reject(error) });
}

beforeEach(() => {
  vi.clearAllMocks();
  resolveOrgContext.mockResolvedValue({
    ok: true,
    accessToken: "token-one",
    organisationId: ORG,
  });
});

describe("openScan", () => {
  it("creates the job for the member's own organisation and returns the link", async () => {
    answers({ grant_link: LINK, grant_token: "t" });
    const result = await openScan(LISTING);

    expect(result).toEqual({ ok: true, grantLink: LINK });
    expect(createScanJob).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { "X-Barrels-Organisation": ORG },
        path: { listing_id: LISTING },
      })
    );
  });

  it("marks a 403 as forbidden so the button can go away", async () => {
    fails(refused(403, { detail: "Missing permission" }));
    expect(await openScan(LISTING)).toEqual({
      ok: false,
      error: SCAN_FORBIDDEN,
      forbidden: true,
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("asks for sign-in on 401 and when there is no session", async () => {
    fails(refused(401));
    expect(await openScan(LISTING)).toEqual({
      ok: false,
      error: SIGN_IN_REQUIRED,
    });
    resolveOrgContext.mockResolvedValue({ ok: false, reason: "signed-out" });
    expect(await openScan(LISTING)).toEqual({
      ok: false,
      error: SIGN_IN_REQUIRED,
    });
  });

  it("explains an organiser with no organisation, 404, 409 and 503", async () => {
    resolveOrgContext.mockResolvedValue({
      ok: false,
      reason: "no-organisation",
    });
    expect(await openScan(LISTING)).toMatchObject({ ok: false });
    expect(createScanJob).not.toHaveBeenCalled();

    resolveOrgContext.mockResolvedValue({
      ok: true,
      accessToken: "t",
      organisationId: ORG,
    });
    fails(refused(404));
    expect(await openScan(LISTING)).toMatchObject({
      error: "That event isn't in your organisation.",
    });
    fails(refused(409, { detail: "This event is closed." }));
    expect(await openScan(LISTING)).toMatchObject({
      error: "This event is closed.",
    });
    fails(refused(503));
    expect(await openScan(LISTING)).toMatchObject({
      error: expect.stringContaining("isn't set up"),
    });
  });

  it("reports an unexpected failure and never follows a non-https link", async () => {
    fails(new Error("boom"));
    expect(await openScan(LISTING)).toMatchObject({ ok: false });
    expect(reportError).toHaveBeenCalledTimes(1);

    answers({ grant_link: "javascript:alert(1)" });
    expect(await openScan(LISTING)).toMatchObject({ ok: false });
    answers({ grant_link: "http://scan.example.test/open#grant=x" });
    expect(await openScan(LISTING)).toMatchObject({ ok: false });
  });

  it("rejects an id that is not a UUID without calling the API", async () => {
    expect(await openScan("not-an-id")).toMatchObject({ ok: false });
    expect(createScanJob).not.toHaveBeenCalled();
  });
});
