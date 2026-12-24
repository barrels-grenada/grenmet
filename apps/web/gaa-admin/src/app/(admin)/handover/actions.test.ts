import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  accept: vi.fn(),
  create: vi.fn(),
  fillIn: vi.fn(),
  organisation: vi.fn(),
  remove: vi.fn(),
  report: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  aviationmetAcceptHandover: mocks.accept,
  aviationmetCreateHandover: mocks.create,
  aviationmetRemoveFromHandover: mocks.remove,
}));
vi.mock("../_components/home-loaders", () => ({
  signedInClient: async () => ({}),
}));
vi.mock("../_components/shift-loaders", () => ({
  loadOrganisation: mocks.organisation,
}));

vi.mock("./fill-in", () => ({ fillIn: mocks.fillIn }));

import {
  acceptHandover,
  refill,
  removeFromHandover,
  writeHandover,
} from "./actions";
import { NO_ANSWER } from "./no-answer";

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
});

it("sends a handover for the person's organisation", async () => {
  mocks.create.mockResolvedValue({ data: { id: "avh_1" } });
  expect(await writeHandover(DRAFT)).toEqual({ ok: true });
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining(DRAFT),
      headers: { "X-Barrels-Organisation": "org_1" },
    })
  );
  expect(mocks.revalidate).toHaveBeenCalledWith("/handover");
});

it("sends nothing that the API would refuse to read", async () => {
  const answer = await writeHandover({ ...DRAFT, shift_code: "" });
  expect(answer).toHaveProperty("error");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("tells an account that could not be checked from one without the right", async () => {
  mocks.organisation.mockResolvedValue({ message: "no", ok: false });
  expect(await acceptHandover("avh_1", "")).toEqual({
    error: expect.stringContaining("Nothing was sent"),
  });
  mocks.organisation.mockResolvedValue({ data: null, ok: true });
  expect(await acceptHandover("avh_1", "")).toEqual({
    error: "Your account cannot write a shift handover.",
  });
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("gives the API's reason, and says so when there was no answer", async () => {
  mocks.accept.mockResolvedValue(refused(409, "Already accepted."));
  expect(await acceptHandover("avh_1", " ok ")).toEqual({
    error: "Already accepted. Copy your notes before you reload the page.",
  });
  expect(mocks.accept).toHaveBeenCalledWith(
    expect.objectContaining({ body: { remark: "ok" } })
  );
  mocks.accept.mockResolvedValue(refused(422, [{ msg: "private text" }]));
  expect(await acceptHandover("avh_1", "")).toEqual({
    error: "Check what you filled in and try again.",
  });
  mocks.accept.mockResolvedValue({ response: { status: 503 } });
  expect(await acceptHandover("avh_1", "")).toEqual(NO_ANSWER);
  expect(mocks.report).toHaveBeenCalledOnce();
});

it("reads the lines of the form's own shift again", async () => {
  mocks.fillIn.mockResolvedValue([]);
  const shift = {
    code: "M",
    from: "2026-12-24T09:30:00Z",
    to: "2026-12-24T18:00:00Z",
  };
  expect(await refill(shift)).toEqual([]);
  expect(mocks.fillIn).toHaveBeenCalledWith(
    expect.objectContaining({ key: "morning", start: new Date(shift.from) }),
    expect.any(Date)
  );
  expect(await refill({ ...shift, code: "X" })).toBeNull();
  expect(await refill({ ...shift, to: "never" })).toBeNull();
  mocks.fillIn.mockRejectedValue(new Error("down"));
  expect(await refill(shift)).toBeNull();
});

it("removes words, and passes on that they were not found", async () => {
  mocks.remove.mockResolvedValueOnce({
    data: {
      also_in: [
        {
          id: "avh_9",
          period_from: "2026-12-10T09:30:00Z",
          position: 42,
          shift_title: "Morning shift",
        },
      ],
    },
  });
  expect(await removeFromHandover("avh_1", " Jo ", "requested")).toHaveProperty(
    "error"
  );
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(await removeFromHandover("avh_1", "Jo Example", "requested")).toEqual({
    elsewhere: [{ id: "avh_9", page: 3, title: "Morning shift, 10 Dec 05:30" }],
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
  expect(await removeFromHandover("avh_1", "Nobody", "mistake")).toEqual({
    error: "These words are not in this handover",
  });
});
