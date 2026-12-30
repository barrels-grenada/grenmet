import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  revalidate: vi.fn(),
  signer: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  aviationmetRecordSentReport: mocks.record,
}));
vi.mock("./home-loaders", () => ({ clientForAccount: mocks.signer }));
vi.mock("./shift-loaders", () => ({
  loadOrganisation: async () => ({ data: "org_1", ok: true }),
}));

import { recordSent } from "./sent-actions";

const ENTRY = {
  channel: "edis" as const,
  for_at: "2026-12-24T18:00:00.000Z",
  kind: "METAR" as const,
  replaces_id: null,
  sent_at: "2026-12-24T18:03:00.000Z",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.record.mockResolvedValue({ data: { id: "s1" } });
});

it("records with the client of the account that opened the page", async () => {
  const client = { of: "ann" };
  mocks.signer.mockResolvedValue({ client });
  expect(await recordSent("account-ann", ENTRY)).toEqual({ ok: true });
  expect(mocks.signer).toHaveBeenCalledWith("account-ann");
  expect(mocks.record.mock.calls[0]?.[0].client).toBe(client);
});

it("records nothing from a page that another account opened", async () => {
  const refused = {
    error: "Not saved",
    signedIn: { email: "ben@example.test", name: "Ben" },
  };
  mocks.signer.mockResolvedValue(refused);
  expect(await recordSent("account-ann", ENTRY)).toEqual(refused);
  expect(mocks.record).not.toHaveBeenCalled();
});
