import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ report: vi.fn(), terms: vi.fn() }));
const { FakeResponseError } = vi.hoisted(() => ({
  FakeResponseError: class extends Error {
    status: number;
    constructor(status: number) {
      super(`failed with status ${status}`);
      this.status = status;
    }
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", () => ({
  authGetDeletionTerms: mocks.terms,
  ResponseError: FakeResponseError,
}));
vi.mock("@/lib/account-api-client", () => ({ accountApiClient: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));

import { restoreDays } from "./deletion-terms";

function apiAnswers(result: Promise<unknown>) {
  mocks.terms.mockReturnValue({ unwrap: () => result });
}

beforeEach(() => vi.clearAllMocks());

describe("restoreDays", () => {
  it("gives the days that the API names", async () => {
    apiAnswers(Promise.resolve({ restore_days: 30 }));
    expect(await restoreDays("token")).toBe(30);
  });

  it("reads an API from before this as wiping at once, without a report", async () => {
    apiAnswers(Promise.reject(new FakeResponseError(404)));
    expect(await restoreDays("token")).toBe(0);
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("keeps to the stricter words when the lookup fails, and reports it", async () => {
    apiAnswers(Promise.reject(new FakeResponseError(500)));
    expect(await restoreDays("token")).toBe(0);
    expect(mocks.report).toHaveBeenCalledOnce();
  });
});
