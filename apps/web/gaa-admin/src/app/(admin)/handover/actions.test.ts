import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  accept: vi.fn(),
  add: vi.fn(),
  create: vi.fn(),
  fillIn: vi.fn(),
  organisation: vi.fn(),
  remove: vi.fn(),
  report: vi.fn(),
  revalidate: vi.fn(),
  signer: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  aviationmetAcceptHandover: mocks.accept,
  aviationmetAddHandoverCorrection: mocks.add,
  aviationmetCreateHandover: mocks.create,
  aviationmetRemoveFromHandover: mocks.remove,
}));
vi.mock("../_components/home-loaders", () => ({
  clientForAccount: mocks.signer,
}));
vi.mock("../_components/shift-loaders", () => ({
  loadOrganisation: mocks.organisation,
}));

vi.mock("./fill-in", () => ({ fillIn: mocks.fillIn }));

import {
  acceptHandover,
  addHandoverCorrection,
  refill,
  removeFromHandover,
  writeHandover,
} from "./actions";
import { NO_ANSWER } from "./no-answer";

const ANN = "account-ann";
const DRAFT = {
  period_from: "2026-12-24T09:30:00Z",
  period_to: "2026-12-24T18:00:00Z",
  previous_id: null,
  shift_code: "M",
  shift_title: "Morning shift",
};
const refused = (status: number, detail: unknown) => ({
  error: { detail },
  response: { status },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organisation.mockResolvedValue({ data: "org_1", ok: true });
  mocks.signer.mockResolvedValue({ client: {} });
});

it("sends a handover for the person's organisation", async () => {
  mocks.create.mockResolvedValue({ data: { id: "avh_1" } });
  expect(await writeHandover(ANN, DRAFT)).toEqual({ ok: true });
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining(DRAFT),
      headers: { "X-Barrels-Organisation": "org_1" },
    })
  );
  expect(mocks.revalidate).toHaveBeenCalledWith("/handover");
});

it("sends nothing that the API would refuse to read", async () => {
  const answer = await writeHandover(ANN, { ...DRAFT, shift_code: "" });
  expect(answer).toHaveProperty("error");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("tells an account that could not be checked from one without the right", async () => {
  mocks.organisation.mockResolvedValue({ message: "no", ok: false });
  expect(await acceptHandover(ANN, "avh_1", "", 0)).toEqual({
    error: expect.stringContaining("Nothing was sent"),
  });
  mocks.organisation.mockResolvedValue({ data: null, ok: true });
  expect(await acceptHandover(ANN, "avh_1", "", 0)).toEqual({
    error: "Your account cannot write a shift handover.",
  });
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("gives the API's reason, and says so when there was no answer", async () => {
  mocks.accept.mockResolvedValue(refused(409, "Words were removed."));
  expect(await acceptHandover(ANN, "avh_1", " ok ", 0)).toEqual({
    error: "Words were removed. Copy your notes before you reload the page.",
  });
  expect(mocks.accept).toHaveBeenCalledWith(
    expect.objectContaining({ body: { remark: "ok", seen_removals: 0 } })
  );
  mocks.accept.mockResolvedValue(refused(422, [{ msg: "private text" }]));
  expect(await acceptHandover(ANN, "avh_1", "", 0)).toEqual({
    error: "Check what you filled in and try again.",
  });
  mocks.accept.mockResolvedValue({ response: { status: 503 } });
  expect(await acceptHandover(ANN, "avh_1", "", 0)).toEqual(NO_ANSWER);
  expect(mocks.report).toHaveBeenCalledOnce();
});

it("reads the lines of the form's own shift again", async () => {
  mocks.fillIn.mockResolvedValue([]);
  const shift = {
    code: "M",
    from: "2026-12-24T09:30:00Z",
    owesFrom: "2026-12-24T10:00:00Z",
    to: "2026-12-24T18:00:00Z",
  };
  expect(await refill(ANN, shift)).toEqual({ lines: [] });
  expect(mocks.fillIn).toHaveBeenCalledWith(
    expect.objectContaining({
      key: "morning",
      owesFrom: new Date(shift.owesFrom),
      start: new Date(shift.from),
    }),
    expect.any(Date)
  );
  expect(await refill(ANN, { ...shift, code: "X" })).toBeNull();
  expect(await refill(ANN, { ...shift, to: "never" })).toBeNull();
  expect(await refill(ANN, { ...shift, owesFrom: "never" })).toBeNull();
  mocks.fillIn.mockRejectedValue(new Error("down"));
  expect(await refill(ANN, shift)).toBeNull();
});

it("reads no lines for another account than the one of the page", async () => {
  const other = {
    error: "Somebody else is signed in.",
    signedIn: { email: "ben@example.com", name: "Ben Example" },
  };
  mocks.signer.mockResolvedValue(other);
  const shift = {
    code: "M",
    from: "2026-12-24T09:30:00Z",
    owesFrom: "2026-12-24T10:00:00Z",
    to: "2026-12-24T18:00:00Z",
  };
  expect(await refill(ANN, shift)).toEqual(other);
  expect(mocks.signer).toHaveBeenCalledWith(ANN);
  expect(mocks.fillIn).not.toHaveBeenCalled();
});

it("removes words, and passes on that they were not found", async () => {
  mocks.remove.mockResolvedValueOnce({
    data: {
      also_in: [
        {
          id: "avh_9",
          period_from: "2026-12-10T09:45:00Z",
          position: 42,
          shift_title: "Morning shift",
        },
      ],
    },
  });
  expect(
    await removeFromHandover(ANN, "avh_1", " Jo ", "requested")
  ).toHaveProperty("error");
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(
    await removeFromHandover(ANN, "avh_1", "Jo Example", "requested")
  ).toEqual({
    elsewhere: [{ id: "avh_9", page: 3, title: "Morning shift, 10 Dec 05:45" }],
  });
  expect(mocks.remove).toHaveBeenCalledWith(
    expect.objectContaining({
      body: { reason: "requested", words: "Jo Example" },
      path: { handover_id: "avh_1" },
    })
  );
  mocks.remove.mockResolvedValue(
    refused(422, "These words are not in this handover")
  );
  expect(await removeFromHandover(ANN, "avh_1", "Nobody", "mistake")).toEqual({
    error: "These words are not in this handover",
  });
});

const BEN = {
  error: "Not saved: another account is signed in now",
  signedIn: { email: "ben@example.test", name: "Ben" },
};

it.each([
  ["a handover", () => writeHandover(ANN, DRAFT), mocks.create],
  ["a signature", () => acceptHandover(ANN, "avh_1", "", 0), mocks.accept],
  [
    "a removal",
    () => removeFromHandover(ANN, "avh_1", "555 1234", "requested"),
    mocks.remove,
  ],
])(
  "sends no %s from a page that another account opened",
  async (_, act, sent) => {
    mocks.signer.mockResolvedValue(BEN);
    expect(await act()).toEqual(BEN);
    expect(mocks.signer).toHaveBeenCalledWith(ANN);
    expect(sent).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  }
);

it("sends with the client that was checked", async () => {
  const client = { of: "ann" };
  mocks.signer.mockResolvedValue({ client });
  mocks.accept.mockResolvedValue({ data: { id: "avh_1" } });
  await acceptHandover(ANN, "avh_1", "", 0);
  expect(mocks.accept.mock.calls[0]?.[0].client).toBe(client);
});

it("checks the account and sends only the correction and counts read", async () => {
  const body = { text: "  Fixed  ", seen_corrections: 2, seen_removals: 1 };
  mocks.add.mockResolvedValue({ data: {} });
  expect(await addHandoverCorrection(ANN, "avh_1", body)).toEqual({ ok: true });
  expect(mocks.signer).toHaveBeenCalledWith(ANN);
  expect(mocks.add).toHaveBeenCalledWith(
    expect.objectContaining({
      path: { handover_id: "avh_1" },
      headers: { "X-Barrels-Organisation": "org_1" },
      body: { ...body, text: "Fixed" },
    })
  );
  expect(mocks.revalidate).toHaveBeenCalledWith("/handover");
  expect(
    await addHandoverCorrection(ANN, "avh_1", { ...body, text: "  " })
  ).toHaveProperty("error");
  expect(mocks.add).toHaveBeenCalledOnce();
});

it("revalidates the record after a correction conflict without resending", async () => {
  mocks.add.mockResolvedValue(refused(409, "The corrections have changed."));
  expect(
    await addHandoverCorrection(ANN, "avh_1", {
      text: "Fixed",
      seen_corrections: 0,
      seen_removals: 0,
    })
  ).toEqual({ error: "The corrections have changed.", conflict: true });
  expect(mocks.revalidate).toHaveBeenCalledWith("/handover");
  expect(mocks.add).toHaveBeenCalledOnce();
});
