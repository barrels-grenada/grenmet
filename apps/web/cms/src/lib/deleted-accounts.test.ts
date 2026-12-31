import { deletedAccountsRequestSchema } from "@barrelsgd/api-client";
import { shouldReportError } from "@barrelsgd/ui/lib/report-error";
import type { Payload } from "payload";
import { APIError } from "payload";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetDeletedAccounts,
  lookForDeletedAccounts,
} from "./deleted-accounts";
import { readFastApiIdentity } from "./fastapi-identity";
import { fastApiStrategy } from "./fastapi-strategy";
import { reportError } from "./report-error";

vi.mock("./report-error", () => ({ reportError: vi.fn() }));
vi.mock("./fastapi-identity", () => ({ readFastApiIdentity: vi.fn() }));

const SECRET = "cms-secret-for-tests-of-at-least-32-chars";
const HOUR = 60 * 60 * 1000;

/** A copy as the CMS keeps it. */
const copy = (id: number, email = `person-${id}@example.test`) => ({
  email,
  fastapiUserId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  id,
  username: `person-${id}`,
});

function cms(people: ReturnType<typeof copy>[]) {
  const update = vi.fn(async (_change: { id: number }) => ({}));
  const find = vi.fn(async () => ({ docs: people }));
  return { find, payload: { find, update } as unknown as Payload, update };
}

/** The API, where `deleted` are gone. Remembers what it was asked. */
function api(deleted: ReturnType<typeof copy>[], status = 200) {
  const asked: { account_ids: string[]; client_secret: string }[] = [];
  const addresses: string[] = [];
  const answer = vi.fn(async (input: Request | string | URL, init?: object) => {
    const request = new Request(input, init);
    addresses.push(request.url);
    // The API answers 422 to anything else.
    const body = deletedAccountsRequestSchema.parse(await request.json());
    asked.push(body);
    const gone = deleted
      .map(({ fastapiUserId }) => fastapiUserId)
      .filter((id) => body.account_ids.includes(id));
    return Response.json({ deleted: gone }, { status });
  });
  vi.stubGlobal("fetch", answer);
  return { addresses, answer, asked };
}

beforeEach(() => {
  vi.stubEnv("PAYLOAD_SECRET", "test-only-secret-of-at-least-32-characters");
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/unused");
  vi.stubEnv("AUTH_API_URL", "http://api.example.test");
  vi.stubEnv("CMS_SSO_CLIENT_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.mocked(reportError).mockClear();
});

describe("forgetDeletedAccounts", () => {
  it("clears the copy of a deleted account and leaves the others", async () => {
    const [gone, stays] = [copy(1), copy(2)];
    const { payload, update } = cms([gone, stays]);
    const { addresses, asked } = api([gone]);
    expect(await forgetDeletedAccounts(payload)).toBe(1);
    expect(addresses).toEqual([
      "http://api.example.test/api/v1/auth/apps/cms/deleted-accounts/check",
    ]);
    expect(asked).toEqual([
      {
        account_ids: [gone.fastapiUserId, stays.fastapiUserId],
        client_secret: SECRET,
      },
    ]);
    expect(update).toHaveBeenCalledExactlyOnceWith({
      collection: "users",
      data: {
        email: "1@deleted.invalid",
        isSuperuser: false,
        permissionKeys: [],
        role: "author",
        username: "Deleted account",
      },
      id: 1,
      overrideAccess: true,
    });
  });

  it("does not ask again about a copy that is already cleared", async () => {
    const { payload, update } = cms([copy(1, "1@deleted.invalid")]);
    const { answer } = api([copy(1)]);
    expect(await forgetDeletedAccounts(payload)).toBe(0);
    expect(answer).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("leaves out an id that is no account id, so the others are still asked about", async () => {
    const [gone, odd] = [copy(1), { ...copy(2), fastapiUserId: "seeded" }];
    const { payload, update } = cms([odd, gone]);
    const { asked } = api([gone]);
    expect(await forgetDeletedAccounts(payload)).toBe(1);
    expect(asked[0]?.account_ids).toEqual([gone.fastapiUserId]);
    expect(update).toHaveBeenCalledOnce();
  });

  it("asks in groups of the size the API takes", async () => {
    const people = Array.from({ length: 501 }, (_, index) => copy(index + 1));
    const last = people.slice(-1);
    const { payload, update } = cms(people);
    const { asked } = api(last);
    expect(await forgetDeletedAccounts(payload)).toBe(1);
    expect(asked.map(({ account_ids }) => account_ids.length)).toEqual([
      500, 1,
    ]);
    expect(update).toHaveBeenCalledOnce();
  });

  it("asks nobody where no one can sign in", async () => {
    vi.stubEnv("CMS_SSO_CLIENT_SECRET", "");
    const { find, payload } = cms([copy(1)]);
    const { answer } = api([copy(1)]);
    expect(await forgetDeletedAccounts(payload)).toBe(0);
    expect(find).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it("clears nothing when the API refuses", async () => {
    const { payload, update } = cms([copy(1)]);
    api([copy(1)], 401);
    await expect(forgetDeletedAccounts(payload)).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
  });

  it("clears the others when one copy cannot be changed, and says that it failed", async () => {
    const people = [copy(1), copy(2)];
    const { payload, update } = cms(people);
    update.mockRejectedValueOnce(new APIError("Not valid", 400));
    api(people);
    await expect(forgetDeletedAccounts(payload)).rejects.toThrow("Not valid");
    expect(update.mock.calls.map(([call]) => call.id)).toEqual([1, 2]);
  });

  it.each([{}, { deleted: null }, { deleted: ["1"] }])(
    "takes an answer of another shape for no answer: %j",
    async (answer) => {
      const { payload, update } = cms([copy(1)]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(answer))
      );
      await expect(forgetDeletedAccounts(payload)).rejects.toThrow("deleted");
      expect(update).not.toHaveBeenCalled();
    }
  );
});

describe("lookForDeletedAccounts", () => {
  it("looks when staff open the CMS, not for a visitor who is not signed in", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-20T10:00:00Z") });
    const editor = copy(2);
    const { payload } = cms([copy(1), editor]);
    const { answer, asked } = api([]);
    const open = () =>
      fastApiStrategy.authenticate({
        headers: new Headers(),
        payload,
        strategyName: "fastapi-session",
      } as unknown as Parameters<typeof fastApiStrategy.authenticate>[0]);

    vi.mocked(readFastApiIdentity).mockResolvedValue(null);
    expect(await open()).toEqual({ user: null });
    expect(answer).not.toHaveBeenCalled();

    vi.mocked(readFastApiIdentity).mockResolvedValue({
      email: editor.email,
      fastapiUserId: editor.fastapiUserId,
      isSuperuser: false,
      permissionKeys: [],
      username: editor.username,
    });
    expect((await open()).user).not.toBeNull();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
  });

  it("looks at most every six hours, and an hour after a look that failed", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-23T10:00:00Z") });
    const { find, payload } = cms([copy(1)]);
    api([], 503);
    lookForDeletedAccounts(payload);
    lookForDeletedAccounts(payload);
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce());
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toBe(
      "cms-deleted-accounts"
    );
    expect(find).toHaveBeenCalledOnce();

    api([]);
    vi.advanceTimersByTime(HOUR - 1000);
    lookForDeletedAccounts(payload);
    expect(find).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    lookForDeletedAccounts(payload);
    expect(find).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(6 * HOUR - 1000);
    lookForDeletedAccounts(payload);
    expect(find).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    lookForDeletedAccounts(payload);
    expect(find).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce());
  });

  it("reports a refusal, which the shared rule would keep to itself", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-26T10:00:00Z") });
    const { payload } = cms([copy(1)]);
    api([], 401);
    lookForDeletedAccounts(payload);
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce());
    const [error] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect(String(error)).toBe(
      "ResponseError 401: Deleted accounts were not cleared"
    );
    expect(shouldReportError(error)).toBe(true);
  });

  it("reports a copy that Payload would not change, without its address", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-27T10:00:00Z") });
    const person = copy(1);
    const { payload, update } = cms([person]);
    update.mockRejectedValue(
      new APIError(`Not valid: ${person.email}`, 400, { value: person.email })
    );
    api([person]);
    lookForDeletedAccounts(payload);
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce());
    const [error] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect(String(error)).toBe(
      "APIError 400: Deleted accounts were not cleared"
    );
    expect((error as Error).cause).toBeUndefined();
    expect(shouldReportError(error)).toBe(true);
  });
});
