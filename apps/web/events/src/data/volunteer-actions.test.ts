import { ResponseError } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED } from "./action-result";

const resolveOrgContext = vi.fn();
const reportError = vi.fn();
const createJob = vi.fn();
const createInvite = vi.fn();
const revokeInvite = vi.fn();
const listInvites = vi.fn();

vi.mock("./org-context", () => ({
  resolveOrgContext: () => resolveOrgContext(),
}));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock("@/lib/api", () => ({ apiOptions: () => ({}) }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  eventsOrgCreateScanJob: (...a: unknown[]) => createJob(...a),
  eventsOrgCreateScanVolunteerInvite: (...a: unknown[]) => createInvite(...a),
  eventsOrgRevokeScanVolunteerInvite: (...a: unknown[]) => revokeInvite(...a),
  eventsOrgListScanVolunteerInvites: (...a: unknown[]) => listInvites(...a),
}));

const { createVolunteerInvite, listVolunteerInvites, revokeVolunteerInvite } =
  await import("./volunteer-actions");
const { SCAN_FORBIDDEN } = await import("./scan-messages");

const LISTING = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const INVITE = "44444444-4444-4444-8444-444444444444";
const ORG = "org-harbour-01";
const LINK =
  "https://scan.example.test/volunteer#invite=invite-secret-tests-01";

function refused(status: number, data: unknown = {}) {
  return new ResponseError({
    data,
    status,
    statusText: "",
    response: new Response(null, { status }),
  } as never);
}
const answers = (mock: ReturnType<typeof vi.fn>, value: unknown) =>
  mock.mockReturnValue({ unwrap: () => Promise.resolve(value) });
const fails = (mock: ReturnType<typeof vi.fn>, error: unknown) =>
  mock.mockReturnValue({ unwrap: () => Promise.reject(error) });

beforeEach(() => {
  vi.clearAllMocks();
  resolveOrgContext.mockResolvedValue({
    ok: true,
    accessToken: "token-one",
    organisationId: ORG,
  });
  answers(createJob, { job_id: JOB });
  answers(listInvites, { open_job_id: null, can_invite: true, invites: [] });
});

describe("createVolunteerInvite", () => {
  it("makes a job then an invite for the member's organisation", async () => {
    answers(createInvite, {
      invite_id: INVITE,
      invite_link: LINK,
      open_by: "2026-12-20T00:00:00Z",
      access_until: "2026-12-21T05:00:00Z",
    });
    const result = await createVolunteerInvite(LISTING);

    expect(result).toEqual({
      ok: true,
      invite: {
        inviteId: INVITE,
        inviteLink: LINK,
        openBy: "2026-12-20T00:00:00Z",
        accessUntil: "2026-12-21T05:00:00Z",
      },
    });
    expect(createInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { "X-Barrels-Organisation": ORG },
        path: { listing_id: LISTING, job_id: JOB },
      })
    );
  });

  it("reuses the event's open job and makes none", async () => {
    answers(listInvites, { open_job_id: JOB, can_invite: true, invites: [] });
    answers(createInvite, {
      invite_id: INVITE,
      invite_link: LINK,
      open_by: "x",
      access_until: "y",
    });
    const result = await createVolunteerInvite(LISTING);
    expect(result.ok).toBe(true);
    expect(createJob).not.toHaveBeenCalled();
    expect(createInvite).toHaveBeenCalledWith(
      expect.objectContaining({ path: { listing_id: LISTING, job_id: JOB } })
    );
  });

  it("makes no job and no invite once the event is over", async () => {
    answers(listInvites, { open_job_id: null, can_invite: false, invites: [] });
    const result = await createVolunteerInvite(LISTING);
    expect(result.ok).toBe(false);
    expect(createJob).not.toHaveBeenCalled();
    expect(createInvite).not.toHaveBeenCalled();
  });

  it("refuses a link that is not https", async () => {
    answers(createInvite, {
      invite_id: INVITE,
      invite_link: "javascript:alert(1)",
      open_by: "x",
      access_until: "y",
    });
    const result = await createVolunteerInvite(LISTING);
    expect(result.ok).toBe(false);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("marks a 403 as forbidden", async () => {
    fails(createJob, refused(403));
    expect(await createVolunteerInvite(LISTING)).toEqual({
      ok: false,
      error: SCAN_FORBIDDEN,
      forbidden: true,
    });
    expect(createInvite).not.toHaveBeenCalled();
  });

  it("asks a signed-out member to sign in", async () => {
    resolveOrgContext.mockResolvedValue({ ok: false, reason: "signed-out" });
    expect(await createVolunteerInvite(LISTING)).toEqual({
      ok: false,
      error: SIGN_IN_REQUIRED,
    });
  });

  it("rejects an id that is not a UUID without calling the API", async () => {
    const result = await createVolunteerInvite("nope");
    expect(result.ok).toBe(false);
    expect(createJob).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure without the link", async () => {
    answers(createInvite, undefined);
    fails(createInvite, refused(500));
    const result = await createVolunteerInvite(LISTING);
    expect(result.ok).toBe(false);
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe("revokeVolunteerInvite", () => {
  it("revokes by event and invite id", async () => {
    answers(revokeInvite, { invite_id: INVITE, revoked: true });
    expect(await revokeVolunteerInvite(LISTING, INVITE)).toEqual({ ok: true });
    expect(revokeInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { "X-Barrels-Organisation": ORG },
        path: { listing_id: LISTING, invite_id: INVITE },
      })
    );
  });

  it("marks a 403 as forbidden", async () => {
    fails(revokeInvite, refused(403));
    const result = await revokeVolunteerInvite(LISTING, INVITE);
    expect(result).toEqual({
      ok: false,
      error: SCAN_FORBIDDEN,
      forbidden: true,
    });
  });

  it("says when the event is not theirs (404)", async () => {
    fails(revokeInvite, refused(404));
    const result = await revokeVolunteerInvite(LISTING, INVITE);
    expect(result.ok).toBe(false);
  });
});

describe("listVolunteerInvites", () => {
  it("maps rows and carries no secret field", async () => {
    answers(listInvites, {
      open_job_id: JOB,
      can_invite: true,
      invites: [
        {
          invite_id: INVITE,
          job_id: JOB,
          created_at: "c",
          bound: true,
          open_by: "o",
          access_until: "a",
          revoked: false,
        },
      ],
    });
    expect(await listVolunteerInvites(LISTING)).toEqual({
      ok: true,
      canInvite: true,
      invites: [
        {
          inviteId: INVITE,
          createdAt: "c",
          bound: true,
          openBy: "o",
          accessUntil: "a",
          revoked: false,
        },
      ],
    });
  });

  it("marks a 403 as forbidden", async () => {
    fails(listInvites, refused(403));
    expect(await listVolunteerInvites(LISTING)).toEqual({
      ok: false,
      error: SCAN_FORBIDDEN,
      forbidden: true,
    });
  });
});
