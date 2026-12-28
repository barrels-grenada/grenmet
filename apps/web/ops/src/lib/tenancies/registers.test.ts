import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  tenanciesCreateLease: vi.fn(),
  tenanciesCreateTemplate: vi.fn(),
  tenanciesCreateTenant: vi.fn(),
  tenanciesCreateUnit: vi.fn(),
  tenanciesDeleteUnit: vi.fn(),
  tenanciesGetMe: vi.fn(),
  tenanciesListTenants: vi.fn(),
  tenanciesListUnits: vi.fn(),
  tenanciesUpdateContacts: vi.fn(),
  tenanciesUpdateTenant: vi.fn(),
  tenanciesUpdateUnit: vi.fn(),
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

import {
  addCompany,
  addList,
  addUnit,
  changeCompany,
  changeUnit,
  draft,
  removeUnit,
  saveContacts,
} from "@/lib/tenancies/registers";

const page = (path: string) => ({ kind: "ok", to: `/gaa/tenancies${path}` });
const sent = (call: ReturnType<typeof vi.fn>) => call.mock.calls[0]?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  for (const call of Object.values(api)) {
    call.mockReturnValue(answers({ id: ID }));
  }
});

describe("a change of a record", () => {
  const unit = {
    code: "K1",
    id: ID,
    in_use: true,
    kind: "shop",
    name: "Kiosk",
    place: "Hall",
    present_tenant: "Example Foods",
    site: "Terminal",
    size_m2: null,
  } as const;
  const { id: _id, present_tenant: _tenant, ...fields } = unit;

  it("goes on top of the unit as it is now, beside what the page showed", async () => {
    api.tenanciesListUnits.mockReturnValue(answers({ data: [unit] }));
    const input = {
      changes: { name: "Corner kiosk" },
      record: ID,
      seen: { name: "Old kiosk" },
    };
    expect(await changeUnit("tok", "gaa", "register", input)).toMatchObject(
      page("/units")
    );
    expect(sent(api.tenanciesUpdateUnit)).toMatchObject({
      body: {
        ...fields,
        name: "Corner kiosk",
        seen: { ...fields, name: "Old kiosk" },
      },
      path: { unit_id: ID },
    });
    expect(sent(api.tenanciesUpdateUnit).body).not.toHaveProperty(
      "present_tenant"
    );
  });

  it("does the same for a company", async () => {
    const company = {
      active: true,
      activity: "Food",
      company_name: "Example Foods",
    };
    api.tenanciesListTenants.mockReturnValue(
      answers({ data: [{ ...company, id: ID }] })
    );
    const input = {
      changes: { active: false },
      record: ID,
      seen: { activity: "Drinks" },
    };
    expect(await changeCompany("tok", "gaa", "register", input)).toMatchObject(
      page("/companies")
    );
    expect(sent(api.tenanciesUpdateTenant)).toMatchObject({
      body: {
        ...company,
        active: false,
        seen: { ...company, activity: "Drinks" },
      },
      path: { tenant_id: ID },
    });
  });

  it("edits records beyond the first 1,000 by their IDs", async () => {
    const lookUp =
      (key: string, row: unknown) =>
      ({ query }: { query: Record<string, unknown> }) =>
        answers(
          query[key] === ID ? { data: [row] } : { data: [], count: 1001 }
        );
    api.tenanciesListUnits.mockImplementation(lookUp("unit_id", unit));
    api.tenanciesListTenants.mockImplementation(
      lookUp("tenant_id", {
        active: true,
        activity: "Food",
        company_name: "Example Foods",
        id: ID,
      })
    );
    const selection = { record: ID, seen: {} };
    await expect(
      changeUnit("tok", "gaa", "register", {
        ...selection,
        changes: { name: "Corner kiosk" },
      })
    ).resolves.toMatchObject(page("/units"));
    await expect(
      changeCompany("tok", "gaa", "register", {
        ...selection,
        changes: { active: false },
      })
    ).resolves.toMatchObject(page("/companies"));
  });

  it("writes nothing for a record that is gone", async () => {
    const gone = answers({ data: [] });
    api.tenanciesListUnits.mockReturnValue(gone);
    api.tenanciesListTenants.mockReturnValue(gone);
    const input = { changes: {}, record: ID, seen: {} };
    for (const change of [changeUnit, changeCompany]) {
      await expect(
        change("tok", "gaa", "register", input)
      ).rejects.toMatchObject({ status: 404 });
    }
    expect(api.tenanciesUpdateUnit).not.toHaveBeenCalled();
    expect(api.tenanciesUpdateTenant).not.toHaveBeenCalled();
  });
});

it("makes a unit and a company that are in use", async () => {
  const unit = {
    code: "K1",
    kind: "shop",
    name: "Kiosk",
    place: "Hall",
    site: "Terminal",
    size_m2: 24.5,
  } as const;
  expect(await addUnit("tok", "gaa", "register", unit)).toMatchObject(
    page("/units")
  );
  expect(sent(api.tenanciesCreateUnit).body).toEqual({ ...unit, in_use: true });
  const company = { activity: "Food", company_name: "Example Foods" };
  expect(await addCompany("tok", "gaa", "register", company)).toMatchObject(
    page("/companies")
  );
  expect(sent(api.tenanciesCreateTenant).body).toEqual({
    ...company,
    active: true,
  });
});

it("names the record in the address and the rest in the body", async () => {
  await removeUnit("tok", "gaa", "register", { unit_id: ID });
  expect(sent(api.tenanciesDeleteUnit).path).toEqual({ unit_id: ID });
  const contacts = { contacts: [], revision: 3 };
  expect(
    await saveContacts("tok", "gaa", "register", { ...contacts, record: ID })
  ).toMatchObject(page(`/companies/${ID}`));
  expect(sent(api.tenanciesUpdateContacts)).toMatchObject({
    body: contacts,
    path: { tenant_id: ID },
  });
  const list = { lines: [{ area: "Hall", item: "Door" }], name: "Kiosks" };
  expect(await addList("tok", "gaa", "register", list)).toMatchObject(
    page("/lists")
  );
  expect(sent(api.tenanciesCreateTemplate).body).toEqual(list);
});

it("drafts once and opens the draft only for who may read it", async () => {
  const input = {
    end_date: "2027-12-31",
    notice_days: 30,
    start_date: "2027-01-01",
    tenant_id: ID,
    unit_id: ID,
  };
  const make = () => draft("tok", "gaa", "register", { ...input, request: ID });
  api.tenanciesGetMe.mockReturnValue(
    answers({ can: ["tenancies.leases.read"] })
  );
  expect(await make()).toMatchObject(page(`/${ID}`));
  expect(sent(api.tenanciesCreateLease)).toMatchObject({
    body: input,
    headers: { "Idempotency-Key": ID },
  });
  expect(sent(api.tenanciesCreateLease).body).not.toHaveProperty("request");
  // It is saved, so a failure to read the rights never says that it is not.
  api.tenanciesGetMe.mockReturnValue({
    unwrap: () => Promise.reject(new Error("down")),
  });
  expect(await make()).toMatchObject(page(""));
});
