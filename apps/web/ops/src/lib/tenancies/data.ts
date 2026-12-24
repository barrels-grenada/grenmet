import "server-only";

import type { ClientInstance, TenancyStatus } from "@barrelsgd/api-client";
import {
  paginatedResponseTenancyDocumentPublicSchema,
  paginatedResponseTenancyItemPublicSchema,
  paginatedResponseTenancyListingSchema,
  paginatedResponseTenancyTemplatePublicSchema,
  paginatedResponseTenancyTenantPublicSchema,
  paginatedResponseTenancyUnitListingSchema,
  tenanciesActivateLease,
  tenanciesAttachDocument,
  tenanciesConfirmHandover,
  tenanciesCreateLease,
  tenanciesCreateTemplate,
  tenanciesCreateTenant,
  tenanciesCreateUnit,
  tenanciesDeleteUnit,
  tenanciesEndLease,
  tenanciesGetContacts,
  tenanciesGetLease,
  tenanciesGetMe,
  tenanciesGiveNoticeLease,
  tenanciesIssueItem,
  tenanciesListDocuments,
  tenanciesListHandovers,
  tenanciesListItems,
  tenanciesListLeases,
  tenanciesListTemplates,
  tenanciesListTenants,
  tenanciesListUnits,
  tenanciesLoseItem,
  tenanciesReturnItem,
  tenanciesStartHandover,
  tenanciesUpdateContacts,
  tenanciesUpdateHandover,
  tenanciesUpdateTenant,
  tenanciesUpdateUnit,
  tenanciesWithdrawDocument,
  tenancyContactsSchema,
  tenancyDocumentPublicSchema,
  tenancyHandoverPublicSchema,
  tenancyItemPublicSchema,
  tenancyListingSchema,
  tenancyMeSchema,
  tenancyPublicSchema,
  tenancyTemplatePublicSchema,
  tenancyTenantPublicSchema,
  tenancyUnitPublicSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { load, write } from "@/lib/org-calls";
import type {
  changeCompanySchema,
  changeUnitSchema,
  checkConfirmSchema,
  checkSaveSchema,
  checkStartSchema,
  contactsSchema,
  documentSchema,
  draftSchema,
  endSchema,
  itemBackSchema,
  itemLostSchema,
  itemSchema,
  listSchema,
  newCompanySchema,
  newUnitSchema,
  nothingSchema,
  removeSchema,
  withdrawSchema,
} from "@/lib/tenancies/inputs";
import { TENANCY_SUBJECT } from "@/lib/tenancies/pages";

/** What a 409 means when the API gave no words. */
const CONFLICT =
  "This changed since you opened it, or that step is not possible now. Look at it as it is.";

const PAGE = 100;
/** The most FastAPI gives at once. */
const ALL = 1000;

export interface LeaseFilter {
  ending_in_days?: number;
  q?: string;
  state?: TenancyStatus;
  uninsured?: boolean;
}

export const tenancyMe = cache((token: string, orgId: string) =>
  orgRequest(token, orgId, tenancyMeSchema, (client) =>
    tenanciesGetMe({ client }).unwrap()
  )
);

async function rights(token: string, orgId: string) {
  return new Set((await tenancyMe(token, orgId)).can);
}

const unitsOf = (token: string, orgId: string, q?: string) =>
  orgRequest(
    token,
    orgId,
    paginatedResponseTenancyUnitListingSchema,
    (client) => tenanciesListUnits({ client, query: { q, size: ALL } }).unwrap()
  );

const companiesOf = (token: string, orgId: string, q?: string) =>
  orgRequest(
    token,
    orgId,
    paginatedResponseTenancyTenantPublicSchema,
    (client) =>
      tenanciesListTenants({ client, query: { q, size: ALL } }).unwrap()
  );

const listsOf = (token: string, orgId: string) =>
  orgRequest(
    token,
    orgId,
    paginatedResponseTenancyTemplatePublicSchema,
    (client) =>
      tenanciesListTemplates({ client, query: { size: ALL } }).unwrap()
  );

const contactsOf = (token: string, orgId: string, company: string) =>
  orgRequest(token, orgId, tenancyContactsSchema, (client) =>
    tenanciesGetContacts({
      client,
      path: { tenant_id: safeId(company) },
    }).unwrap()
  );

const leaseOf = (token: string, orgId: string, id: string) =>
  orgRequest(token, orgId, tenancyListingSchema, (client) =>
    tenanciesGetLease({ client, path: { tenancy_id: safeId(id) } }).unwrap()
  );

export function loadTenancies(token: string, slug: string, query: LeaseFilter) {
  return load(token, slug, async (orgId) => {
    const can = await rights(token, orgId);
    const page = can.has("tenancies.leases.read")
      ? await orgRequest(
          token,
          orgId,
          paginatedResponseTenancyListingSchema,
          (client) =>
            tenanciesListLeases({
              client,
              query: { ...query, size: PAGE },
            }).unwrap()
        )
      : null;
    return { can, page };
  });
}

/** One tenancy with the parts this person may read; null for the others. */
export function loadTenancy(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [can, lease] = await Promise.all([
      rights(token, orgId),
      leaseOf(token, orgId, id),
    ]);
    const path = { tenancy_id: safeId(id) };
    const [documents, checks, items, contacts] = await Promise.all([
      can.has("tenancies.documents.read")
        ? orgRequest(
            token,
            orgId,
            paginatedResponseTenancyDocumentPublicSchema,
            (client) =>
              tenanciesListDocuments({
                client,
                path,
                query: { size: ALL },
              }).unwrap()
          )
        : null,
      can.has("tenancies.handovers.read") ? checksOf(token, orgId, id) : null,
      can.has("tenancies.items.read")
        ? orgRequest(
            token,
            orgId,
            paginatedResponseTenancyItemPublicSchema,
            (client) =>
              tenanciesListItems({
                client,
                path,
                query: { size: ALL },
              }).unwrap()
          )
        : null,
      can.has("tenancies.contacts.read")
        ? contactsOf(token, orgId, lease.tenant_id)
        : null,
    ]);
    return {
      can,
      checks,
      documents: documents?.data ?? null,
      items: items?.data ?? null,
      lease,
      people: contacts?.contacts.map(({ name }) => name) ?? [],
    };
  });
}

const checksOf = (token: string, orgId: string, id: string) =>
  orgRequest(token, orgId, z.array(tenancyHandoverPublicSchema), (client) =>
    tenanciesListHandovers({
      client,
      path: { tenancy_id: safeId(id) },
    }).unwrap()
  );

export function loadChecks(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [me, lease, checks] = await Promise.all([
      tenancyMe(token, orgId),
      leaseOf(token, orgId, id),
      checksOf(token, orgId, id),
    ]);
    const can = new Set(me.can);
    const [lists, contacts] = await Promise.all([
      can.has("tenancies.handovers.create") &&
      can.has("tenancies.templates.read")
        ? listsOf(token, orgId)
        : null,
      can.has("tenancies.contacts.read")
        ? contactsOf(token, orgId, lease.tenant_id)
        : null,
    ]);
    return {
      can,
      checks,
      lease,
      lists: lists?.data ?? [],
      me,
      people: contacts?.contacts.map(({ name }) => name) ?? [],
    };
  });
}

/** The form of a draft; `after` is the tenancy that the new one follows. */
export function loadDraft(token: string, slug: string, after?: string) {
  return load(token, slug, async (orgId) => {
    const can = await rights(token, orgId);
    const [units, companies, before] = await Promise.all([
      unitsOf(token, orgId),
      companiesOf(token, orgId),
      after ? leaseOf(token, orgId, after) : null,
    ]);
    return {
      before,
      can,
      companies: companies.data.filter(({ active }) => active),
      units: units.data.filter(({ in_use }) => in_use),
    };
  });
}

export function loadUnits(token: string, slug: string, q?: string) {
  return load(token, slug, async (orgId) => {
    const [can, page] = await Promise.all([
      rights(token, orgId),
      unitsOf(token, orgId, q),
    ]);
    return { can, page };
  });
}

export function loadCompanies(token: string, slug: string, q?: string) {
  return load(token, slug, async (orgId) => {
    const [can, page] = await Promise.all([
      rights(token, orgId),
      companiesOf(token, orgId, q),
    ]);
    return { can, page };
  });
}

export function loadContacts(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [can, companies, contacts] = await Promise.all([
      rights(token, orgId),
      companiesOf(token, orgId),
      contactsOf(token, orgId, id),
    ]);
    const company = companies.data.find((one) => one.id === id);
    if (!company) throw new OpsApiError(404);
    return { can, company, ...contacts };
  });
}

export function loadLists(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [can, page] = await Promise.all([
      rights(token, orgId),
      listsOf(token, orgId),
    ]);
    return { can, lists: page.data };
  });
}

type Form = keyof typeof TENANCY_SUBJECT;
type Input<S extends z.ZodType> = z.output<S>;

function done(slug: string, form: Form, page: string): ActionResult {
  return {
    kind: "ok",
    message: TENANCY_SUBJECT[form],
    to: `/${encodeURIComponent(slug)}/tenancies${page}`,
  };
}

/** One write that leads back to a page of the tenancies. */
const save = <S extends z.ZodType>(
  token: string,
  slug: string,
  form: Form,
  page: string,
  schema: S,
  operation: (client: ClientInstance) => Promise<unknown>
) =>
  write(token, slug, CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, schema, operation);
    return done(slug, form, page);
  });

/** The form routes give every action the id in the address; here it says nothing. */
type Register<S extends z.ZodType> = (
  token: string,
  slug: string,
  register: string,
  input: Input<S>
) => Promise<ActionResult>;

export const addUnit: Register<typeof newUnitSchema> = (
  token,
  slug,
  _,
  input
) =>
  save(
    token,
    slug,
    "tenancy-unit",
    "/units",
    tenancyUnitPublicSchema,
    (client) =>
      tenanciesCreateUnit({ body: { ...input, in_use: true }, client }).unwrap()
  );

/**
 * FastAPI takes the whole record, so the changes go on top of how it is now. Beside
 * it goes what the page showed: a field that somebody changed since is refused.
 */
export const changeUnit: Register<typeof changeUnitSchema> = (
  token,
  slug,
  _,
  { changes, record, seen }
) =>
  write(token, slug, CONFLICT, async (orgId) => {
    const { data } = await unitsOf(token, orgId);
    const now = data.find(({ id }) => id === record);
    if (!now) throw new OpsApiError(404);
    const { id, present_tenant, ...fields } = now;
    await orgRequest(token, orgId, tenancyUnitPublicSchema, (client) =>
      tenanciesUpdateUnit({
        body: { ...fields, ...changes, seen: { ...fields, ...seen } },
        client,
        path: { unit_id: id },
      }).unwrap()
    );
    return done(slug, "tenancy-unit", "/units");
  });

export const removeUnit: Register<typeof removeSchema> = (
  token,
  slug,
  _,
  { unit_id }
) =>
  save(token, slug, "tenancy-unit-remove", "/units", z.unknown(), (client) =>
    tenanciesDeleteUnit({ client, path: { unit_id } }).unwrap()
  );

export const addCompany: Register<typeof newCompanySchema> = (
  token,
  slug,
  _,
  input
) =>
  save(
    token,
    slug,
    "tenancy-company",
    "/companies",
    tenancyTenantPublicSchema,
    (client) =>
      tenanciesCreateTenant({
        body: { ...input, active: true },
        client,
      }).unwrap()
  );

export const changeCompany: Register<typeof changeCompanySchema> = (
  token,
  slug,
  _,
  { changes, record, seen }
) =>
  write(token, slug, CONFLICT, async (orgId) => {
    const { data } = await companiesOf(token, orgId);
    const now = data.find(({ id }) => id === record);
    if (!now) throw new OpsApiError(404);
    const { id, ...fields } = now;
    await orgRequest(token, orgId, tenancyTenantPublicSchema, (client) =>
      tenanciesUpdateTenant({
        body: { ...fields, ...changes, seen: { ...fields, ...seen } },
        client,
        path: { tenant_id: id },
      }).unwrap()
    );
    return done(slug, "tenancy-company", "/companies");
  });

export const saveContacts: Register<typeof contactsSchema> = (
  token,
  slug,
  _,
  { record, ...body }
) =>
  save(
    token,
    slug,
    "tenancy-contacts",
    `/companies/${encodeURIComponent(record)}`,
    tenancyContactsSchema,
    (client) =>
      tenanciesUpdateContacts({
        body,
        client,
        path: { tenant_id: record },
      }).unwrap()
  );

export const addList: Register<typeof listSchema> = (token, slug, _, body) =>
  save(
    token,
    slug,
    "tenancy-list",
    "/lists",
    tenancyTemplatePublicSchema,
    (client) => tenanciesCreateTemplate({ body, client }).unwrap()
  );

export const draft: Register<typeof draftSchema> = (
  token,
  slug,
  _,
  { request, ...body }
) =>
  write(token, slug, CONFLICT, async (orgId) => {
    const made = await orgRequest(token, orgId, tenancyPublicSchema, (client) =>
      tenanciesCreateLease({
        body,
        client,
        headers: onceHeaders(request),
      }).unwrap()
    );
    // Drafting is a role of its own, which may not open the tenancies.
    const can = await rights(token, orgId).catch(() => new Set<string>());
    const page = can.has("tenancies.leases.read")
      ? `/${encodeURIComponent(made.id)}`
      : "";
    return done(slug, "tenancy-draft", page);
  });

type Step<S extends z.ZodType> = Register<S>;
const leasePage = (id: string) => `/${encodeURIComponent(id)}`;
const checkPage = (id: string) => `${leasePage(id)}/check`;

export const startTenancy: Step<typeof nothingSchema> = (token, slug, id) =>
  save(
    token,
    slug,
    "tenancy-start",
    leasePage(id),
    tenancyPublicSchema,
    (client) =>
      tenanciesActivateLease({
        client,
        path: { tenancy_id: safeId(id) },
      }).unwrap()
  );

export const giveNotice: Step<typeof nothingSchema> = (token, slug, id) =>
  save(
    token,
    slug,
    "tenancy-notice",
    leasePage(id),
    tenancyPublicSchema,
    (client) =>
      tenanciesGiveNoticeLease({
        client,
        path: { tenancy_id: safeId(id) },
      }).unwrap()
  );

export const endTenancy: Step<typeof endSchema> = (token, slug, id, body) =>
  save(
    token,
    slug,
    "tenancy-end",
    leasePage(id),
    tenancyPublicSchema,
    (client) =>
      tenanciesEndLease({
        body,
        client,
        path: { tenancy_id: safeId(id) },
      }).unwrap()
  );

export const addDocument: Step<typeof documentSchema> = (
  token,
  slug,
  id,
  { photo_ids, ...input }
) =>
  save(
    token,
    slug,
    "tenancy-document",
    leasePage(id),
    tenancyDocumentPublicSchema,
    (client) =>
      tenanciesAttachDocument({
        body: { ...input, file_id: photo_ids },
        client,
        path: { tenancy_id: safeId(id) },
      }).unwrap()
  );

export const withdrawDocument: Step<typeof withdrawSchema> = (
  token,
  slug,
  id,
  { document_id, reason }
) =>
  save(
    token,
    slug,
    "tenancy-withdraw",
    leasePage(id),
    tenancyDocumentPublicSchema,
    (client) =>
      tenanciesWithdrawDocument({
        body: { reason },
        client,
        path: { document_id, tenancy_id: safeId(id) },
      }).unwrap()
  );

export const handOut: Step<typeof itemSchema> = (
  token,
  slug,
  id,
  { request, ...input }
) =>
  save(
    token,
    slug,
    "tenancy-item",
    leasePage(id),
    tenancyItemPublicSchema,
    (client) =>
      tenanciesIssueItem({
        body: { ...input, tenancy_id: safeId(id) },
        client,
        headers: onceHeaders(request),
      }).unwrap()
  );

export const itemBack: Step<typeof itemBackSchema> = (
  token,
  slug,
  id,
  { item_id }
) =>
  save(
    token,
    slug,
    "tenancy-item-back",
    leasePage(id),
    tenancyItemPublicSchema,
    (client) => tenanciesReturnItem({ client, path: { item_id } }).unwrap()
  );

export const itemLost: Step<typeof itemLostSchema> = (
  token,
  slug,
  id,
  { item_id, reason }
) =>
  save(
    token,
    slug,
    "tenancy-item-lost",
    leasePage(id),
    tenancyItemPublicSchema,
    (client) =>
      tenanciesLoseItem({
        body: { reason },
        client,
        path: { item_id },
      }).unwrap()
  );

export const startCheck: Step<typeof checkStartSchema> = (
  token,
  slug,
  id,
  input
) =>
  save(
    token,
    slug,
    "tenancy-check-start",
    checkPage(id),
    tenancyHandoverPublicSchema,
    (client) =>
      tenanciesStartHandover({
        body: { ...input, tenancy_id: safeId(id) },
        client,
      }).unwrap()
  );

export const saveCheck: Step<typeof checkSaveSchema> = (
  token,
  slug,
  id,
  { check_id, ...body }
) =>
  save(
    token,
    slug,
    "tenancy-check-save",
    checkPage(id),
    tenancyHandoverPublicSchema,
    (client) =>
      tenanciesUpdateHandover({ body, client, path: { check_id } }).unwrap()
  );

export const confirmCheck: Step<typeof checkConfirmSchema> = (
  token,
  slug,
  id,
  { check_id, ...body }
) =>
  save(
    token,
    slug,
    "tenancy-check-confirm",
    checkPage(id),
    tenancyHandoverPublicSchema,
    (client) =>
      tenanciesConfirmHandover({ body, client, path: { check_id } }).unwrap()
  );
