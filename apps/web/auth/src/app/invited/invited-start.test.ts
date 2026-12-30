import { afterEach, expect, it, vi } from "vitest";

const signedInPerson = vi.hoisted(() => vi.fn());
const accountPageUrlFor = vi.hoisted(() => vi.fn());
const readStaffInvitation = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/signed-in-person", () => ({ signedInPerson }));
vi.mock("@/lib/account-links", () => ({ accountPageUrlFor }));
vi.mock("@/lib/modern-auth", () => ({ readStaffInvitation }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import { AuthApiError } from "@barrelsgd/auth";
import { readInvitationAction } from "./actions";
import { GET } from "./start/route";

afterEach(() => vi.clearAllMocks());

it("opens step 3 for the person who just signed in", async () => {
  signedInPerson.mockResolvedValue({ id: "kim" });
  accountPageUrlFor.mockReturnValue("https://account.test/auth/start?x=1");
  await expect(GET()).rejects.toThrow("redirect:https://account.test/auth/");
  expect(accountPageUrlFor).toHaveBeenCalledWith("kim", "/welcome/work");
});

it("asks a signed-out visitor to sign in and comes back", async () => {
  signedInPerson.mockResolvedValue(null);
  await expect(GET()).rejects.toThrow("redirect:/?returnTo=%2Finvited%2Fstart");
});

it("tells an ended invitation from a service that is down", async () => {
  const token = "t".repeat(64);
  readStaffInvitation.mockRejectedValueOnce(new AuthApiError(400, "ended"));
  expect(await readInvitationAction(token)).toEqual({ status: "ended" });
  expect(reportError).not.toHaveBeenCalled();
  readStaffInvitation.mockRejectedValueOnce(new AuthApiError(503, "down"));
  expect(await readInvitationAction(token)).toEqual({ status: "unavailable" });
  expect(reportError).toHaveBeenCalledOnce();
  expect(await readInvitationAction("short")).toEqual({ status: "ended" });
  expect(readStaffInvitation).toHaveBeenCalledTimes(2);
});
