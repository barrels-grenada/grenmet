import { beforeEach, expect, it, vi } from "vitest";

const { confirmProofNeeds, getSession } = vi.hoisted(() => ({
  confirmProofNeeds: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock("@/lib/account-api-client", () => ({ confirmProofNeeds }));
vi.mock("@/lib/session", () => ({ getSession }));

import { exportProofAction } from "./actions";

const NEEDS = { hasPassword: true, twoStep: false };

beforeEach(() => {
  vi.clearAllMocks();
  confirmProofNeeds.mockResolvedValue(NEEDS);
  getSession.mockResolvedValue({ accessToken: "tok", userId: "ann-id" });
});

it("says what to ask the account the page was opened for", async () => {
  expect(await exportProofAction("ann-id")).toEqual(NEEDS);
});

it.each([
  ["another account", "ben-id", "another account is signed in now"],
  ["no account", "", "this page is out of date"],
])("tells nothing to a page of %s", async (_name, account, why) => {
  expect(await exportProofAction(account)).toEqual({
    refused: expect.stringContaining(`Nothing was downloaded: ${why}`),
  });
  expect(confirmProofNeeds).not.toHaveBeenCalled();
});
