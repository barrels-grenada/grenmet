import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  tenanciesActivateLease: vi.fn(),
  tenanciesAttachDocument: vi.fn(),
  tenanciesConfirmHandover: vi.fn(),
  tenanciesEndLease: vi.fn(),
  tenanciesGiveNoticeLease: vi.fn(),
  tenanciesIssueItem: vi.fn(),
  tenanciesLoseItem: vi.fn(),
  tenanciesReturnItem: vi.fn(),
  tenanciesStartHandover: vi.fn(),
  tenanciesUpdateHandover: vi.fn(),
  tenanciesWithdrawDocument: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  ...api,
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  orgRequest: (
    _token: string,
    _org: string,
    _schema: unknown,
    operation: (client: unknown) => Promise<unknown>
  ) => operation({}),
}));
const work = vi.hoisted(
  () =>
    (_token: string, _slug: string, ...rest: unknown[]) =>
      (rest.at(-1) as (org: string) => Promise<unknown>)("org_1")
);
vi.mock("@/lib/org-calls", () => ({ load: work, write: work }));

const ID = "00000000-0000-4000-8000-0000000000aa";
const answers = (value: unknown) => ({ unwrap: () => Promise.resolve(value) });
const OTHER = "00000000-0000-4000-8000-0000000000bb";

import {
  addDocument,
  confirmCheck,
  endTenancy,
  giveNotice,
  handOut,
  itemBack,
  itemLost,
  saveCheck,
  startCheck,
  startTenancy,
  withdrawDocument,
} from "@/lib/tenancies/steps";

const lease = { tenancy_id: ID };
const lines = [{ area: "Hall", condition: "Good", item: "Door", note: null }];
const item = {
  description: "Front door",
  issued_to: "Pat One",
  kind: "key",
  number: "K-1",
  quantity: 1,
} as const;

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset().mockReturnValue(answers({}));
  }
});

it.each([
  {
    api: "tenanciesActivateLease",
    does: () => startTenancy("tok", "gaa", ID, {}),
    sends: { path: lease },
  },
  {
    api: "tenanciesGiveNoticeLease",
    does: () => giveNotice("tok", "gaa", ID, {}),
    sends: { path: lease },
  },
  {
    api: "tenanciesEndLease",
    does: () => endTenancy("tok", "gaa", ID, { reason: "Moved" }),
    sends: { body: { reason: "Moved" }, path: lease },
  },
  {
    api: "tenanciesAttachDocument",
    does: () =>
      addDocument("tok", "gaa", ID, {
        expiry_date: "2027-12-31",
        kind: "insurance",
        photo_ids: OTHER,
      }),
    sends: {
      body: { expiry_date: "2027-12-31", file_id: OTHER, kind: "insurance" },
      path: lease,
    },
  },
  {
    api: "tenanciesWithdrawDocument",
    does: () =>
      withdrawDocument("tok", "gaa", ID, {
        document_id: OTHER,
        reason: "Wrong page",
      }),
    sends: {
      body: { reason: "Wrong page" },
      path: { document_id: OTHER, tenancy_id: ID },
    },
  },
  {
    api: "tenanciesIssueItem",
    does: () => handOut("tok", "gaa", ID, { ...item, request: OTHER }),
    sends: {
      body: { ...item, tenancy_id: ID },
      headers: { "Idempotency-Key": OTHER },
    },
  },
  {
    api: "tenanciesReturnItem",
    does: () => itemBack("tok", "gaa", ID, { item_id: OTHER }),
    sends: { path: { item_id: OTHER } },
  },
  {
    api: "tenanciesLoseItem",
    does: () =>
      itemLost("tok", "gaa", ID, { item_id: OTHER, reason: "Dropped" }),
    sends: { body: { reason: "Dropped" }, path: { item_id: OTHER } },
  },
] as const)(
  "$api gets the step and leads back to the tenancy",
  async (step) => {
    expect(await step.does()).toMatchObject({
      kind: "ok",
      to: `/gaa/tenancies/${ID}`,
    });
    expect(api[step.api]).toHaveBeenCalledExactlyOnceWith({
      client: {},
      ...step.sends,
    });
  }
);

it.each([
  {
    api: "tenanciesStartHandover",
    does: () =>
      startCheck("tok", "gaa", ID, { kind: "move-in", template_id: OTHER }),
    sends: { body: { kind: "move-in", template_id: OTHER, tenancy_id: ID } },
  },
  {
    api: "tenanciesUpdateHandover",
    does: () =>
      saveCheck("tok", "gaa", ID, { check_id: OTHER, lines, revision: 2 }),
    sends: { body: { lines, revision: 2 }, path: { check_id: OTHER } },
  },
  {
    api: "tenanciesConfirmHandover",
    does: () =>
      confirmCheck("tok", "gaa", ID, {
        check_id: OTHER,
        officer: "Fay Example",
        representative: "Pat One",
        revision: 3,
      }),
    // The revision that was read: a change since then is refused.
    sends: {
      body: {
        officer: "Fay Example",
        representative: "Pat One",
        revision: 3,
      },
      path: { check_id: OTHER },
    },
  },
] as const)(
  "$api gets the check and leads back to the checks",
  async (step) => {
    expect(await step.does()).toMatchObject({
      kind: "ok",
      to: `/gaa/tenancies/${ID}/check`,
    });
    expect(api[step.api]).toHaveBeenCalledExactlyOnceWith({
      client: {},
      ...step.sends,
    });
  }
);
