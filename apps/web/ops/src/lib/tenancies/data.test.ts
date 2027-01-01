import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  tenanciesGetContacts: vi.fn(),
  tenanciesGetLease: vi.fn(),
  tenanciesGetMe: vi.fn(),
  tenanciesListDocuments: vi.fn(),
  tenanciesListHandovers: vi.fn(),
  tenanciesListItems: vi.fn(),
  tenanciesListLeases: vi.fn(),
  tenanciesListTemplates: vi.fn(),
  tenanciesListTenants: vi.fn(),
  tenanciesListUnits: vi.fn(),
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
const may = (...keys: string[]) =>
  api.tenanciesGetMe.mockReturnValue(
    answers({ can: keys.map((key) => `tenancies.${key}`), user_id: "u-me" })
  );

import {
  loadChecks,
  loadContacts,
  loadDraft,
  loadTenancies,
  loadTenancy,
} from "@/lib/tenancies/data";

beforeEach(() => {
  vi.clearAllMocks();
  const list = answers({ count: 1, data: [{ id: "x-1" }] });
  for (const call of Object.values(api)) call.mockReturnValue(list);
  api.tenanciesGetLease.mockReturnValue(answers({ tenant_id: ID }));
  api.tenanciesGetContacts.mockReturnValue(
    answers({ contacts: [{ name: "Pat One" }], revision: 3 })
  );
  api.tenanciesListHandovers.mockReturnValue(answers([{ id: "h-1" }]));
});

it("asks for the list only for who may read tenancies", async () => {
  may("leases.create");
  expect(await loadTenancies("tok", "gaa", {})).toMatchObject({ page: null });
  expect(api.tenanciesListLeases).not.toHaveBeenCalled();
  may("leases.read");
  await loadTenancies("tok", "gaa", { q: "Kiosk", uninsured: true });
  expect(api.tenanciesListLeases).toHaveBeenCalledWith(
    expect.objectContaining({
      query: { q: "Kiosk", size: 100, uninsured: true },
    })
  );
});

it("reads only the parts of a tenancy that the role allows", async () => {
  may("leases.read", "items.read");
  api.tenanciesListItems
    .mockReturnValueOnce(answers({ count: 1200, data: [{ id: "back" }] }))
    .mockReturnValueOnce(answers({ count: 4, data: [{ id: "out" }] }));
  expect(await loadTenancy("tok", "gaa", ID, 2, 1)).toMatchObject({
    checks: null,
    documents: null,
    items: { count: 1200, data: [{ id: "back" }] },
    outstanding: { count: 4, data: [{ id: "out" }] },
    people: [],
  });
  expect(api.tenanciesListItems).toHaveBeenCalledWith(
    expect.objectContaining({
      query: { outstanding: false, page: 2, size: 100 },
    })
  );
  expect(api.tenanciesListItems).toHaveBeenCalledWith(
    expect.objectContaining({
      query: { outstanding: true, page: 1, size: 100 },
    })
  );
  for (const call of [
    api.tenanciesGetContacts,
    api.tenanciesListDocuments,
    api.tenanciesListHandovers,
  ]) {
    expect(call).not.toHaveBeenCalled();
  }
  may("documents.read", "handovers.read", "contacts.read");
  expect(await loadTenancy("tok", "gaa", ID)).toMatchObject({
    checks: [{ id: "h-1" }],
    documents: [{ id: "x-1" }],
    items: null,
    outstanding: null,
    people: ["Pat One"],
  });
});

it("offers the lists of a check only to who may start one", async () => {
  may("handovers.read", "templates.read");
  expect(await loadChecks("tok", "gaa", ID)).toMatchObject({
    lists: [],
    me: { user_id: "u-me" },
    people: [],
  });
  may("handovers.create", "templates.read", "contacts.read");
  expect(await loadChecks("tok", "gaa", ID)).toMatchObject({
    lists: [{ id: "x-1" }],
    people: ["Pat One"],
  });
});

it("offers only units and companies that are in use for a draft", async () => {
  may("leases.create");
  const both = (field: string) =>
    answers({
      data: [
        { [field]: true, id: "yes" },
        { [field]: false, id: "no" },
      ],
    });
  api.tenanciesListUnits.mockReturnValue(both("in_use"));
  api.tenanciesListTenants.mockReturnValue(both("active"));
  expect(await loadDraft("tok", "gaa")).toMatchObject({
    before: null,
    companies: [{ id: "yes" }],
    units: [{ id: "yes" }],
  });
  expect(api.tenanciesGetLease).not.toHaveBeenCalled();
});

it("opens contacts by company ID even beyond the first 1,000", async () => {
  may("contacts.read");
  api.tenanciesListTenants.mockImplementation(({ query }) =>
    answers(
      query.tenant_id === ID
        ? { data: [{ id: ID }] }
        : { data: [], count: 1001 }
    )
  );
  await expect(loadContacts("tok", "gaa", ID)).resolves.toMatchObject({
    company: { id: ID },
    revision: 3,
  });
});

it("finds no contacts for a company that is missing", async () => {
  may("contacts.read");
  await expect(loadContacts("tok", "gaa", ID)).rejects.toMatchObject({
    status: 404,
  });
});
