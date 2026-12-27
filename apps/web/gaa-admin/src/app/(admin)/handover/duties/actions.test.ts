import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  organisation: vi.fn(),
  report: vi.fn(),
  revalidate: vi.fn(),
  signer: vi.fn(),
  update: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  aviationmetUpdateSettings: mocks.update,
}));
vi.mock("../../_components/home-loaders", () => ({
  clientForAccount: mocks.signer,
}));
vi.mock("../../_components/shift-loaders", () => ({
  loadOrganisation: mocks.organisation,
}));

import { saveDuties } from "./actions";

const DUTY = {
  grace_minutes: 15,
  kind: "morning" as const,
  season_from: null,
  season_to: null,
  shift: "morning" as const,
  time: "07:00",
};
const UNSURE = /cannot tell whether it was saved/u;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.organisation.mockResolvedValue({ data: "org_1", ok: true });
  mocks.signer.mockResolvedValue({ client: {} });
});

it("saves the list, and only the list, for the person's organisation", async () => {
  mocks.update.mockResolvedValue({ data: {} });
  expect(await saveDuties("account-ann", [DUTY], null)).toEqual({ ok: true });
  expect(await saveDuties("account-ann", null, null)).toEqual({ ok: true });
  expect(mocks.update.mock.calls.map(([options]) => options.body)).toEqual([
    { shift_duties: [DUTY], shift_duties_before: null },
    { shift_duties: null, shift_duties_before: null },
  ]);
  expect(mocks.update.mock.calls[0]?.[0].headers).toEqual({
    "X-Barrels-Organisation": "org_1",
  });
  expect(mocks.revalidate).toHaveBeenCalledWith("/");
});

it("does not send a time that is none", async () => {
  expect(
    await saveDuties("account-ann", [{ ...DUTY, time: "" }], null)
  ).toEqual({
    error: "Fill in every time, such as 07:00.",
  });
  expect(mocks.update).not.toHaveBeenCalled();
});

it("says what was refused, and says so when nobody can tell", async () => {
  mocks.update.mockResolvedValueOnce({ response: { status: 403 } });
  expect(await saveDuties("account-ann", [DUTY], null)).toEqual({
    error: "Your account cannot change what the shifts owe.",
  });
  mocks.update.mockResolvedValueOnce({ response: { status: 409 } });
  expect(await saveDuties("account-ann", [DUTY], null)).toEqual({
    error: expect.stringContaining("Somebody else changed this list"),
  });
  expect(mocks.report).not.toHaveBeenCalled();
  mocks.update.mockRejectedValueOnce(new Error("network"));
  expect(await saveDuties("account-ann", [DUTY], null)).toEqual({
    error: expect.stringMatching(UNSURE),
  });
  expect(mocks.report).toHaveBeenCalledTimes(1);
  expect(mocks.revalidate).not.toHaveBeenCalled();
});

it("saves nothing from a page that another account opened", async () => {
  const refused = {
    error: "Not saved",
    signedIn: { email: "ben@example.test", name: "Ben" },
  };
  mocks.signer.mockResolvedValue(refused);
  expect(await saveDuties("account-ann", [DUTY], null)).toEqual(refused);
  expect(mocks.signer).toHaveBeenCalledWith("account-ann");
  expect(mocks.update).not.toHaveBeenCalled();
});
