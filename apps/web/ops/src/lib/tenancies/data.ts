import "server-only";

import type { TenancyStatus } from "@barrelsgd/api-client";
import {
  paginatedResponseTenancyDocumentPublicSchema,
  paginatedResponseTenancyItemPublicSchema,
  paginatedResponseTenancyListingSchema,
  paginatedResponseTenancyTemplatePublicSchema,
  paginatedResponseTenancyTenantPublicSchema,
  paginatedResponseTenancyUnitListingSchema,
  tenanciesGetContacts,
  tenanciesGetLease,
  tenanciesGetMe,
  tenanciesListDocuments,
  tenanciesListHandovers,
  tenanciesListItems,
  tenanciesListLeases,
  tenanciesListTemplates,
  tenanciesListTenants,
  tenanciesListUnits,
  tenancyContactsSchema,
  tenancyHandoverPublicSchema,
  tenancyListingSchema,
  tenancyMeSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { z } from "zod";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { load } from "@/lib/org-calls";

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

export async function rights(token: string, orgId: string) {
  return new Set((await tenancyMe(token, orgId)).can);
}

const unitsOf = (token: string, orgId: string, q?: string, unitId?: string) =>
  orgRequest(
    token,
    orgId,
    paginatedResponseTenancyUnitListingSchema,
    (client) =>
      tenanciesListUnits({
        client,
        query: unitId ? { size: 1, unit_id: unitId } : { q, size: ALL },
      }).unwrap()
  );

const companiesOf = (
  token: string,
  orgId: string,
  q?: string,
  tenantId?: string
) =>
  orgRequest(
    token,
    orgId,
    paginatedResponseTenancyTenantPublicSchema,
    (client) =>
      tenanciesListTenants({
        client,
        query: tenantId ? { size: 1, tenant_id: tenantId } : { q, size: ALL },
      }).unwrap()
  );

export async function unitOf(token: string, orgId: string, id: string) {
  const { data } = await unitsOf(token, orgId, undefined, safeId(id));
  const unit = data.find((one) => one.id === id);
  if (!unit) throw new OpsApiError(404);
  return unit;
}

export async function companyOf(token: string, orgId: string, id: string) {
  const { data } = await companiesOf(token, orgId, undefined, safeId(id));
  const company = data.find((one) => one.id === id);
  if (!company) throw new OpsApiError(404);
  return company;
}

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
export function loadTenancy(
  token: string,
  slug: string,
  id: string,
  historyPage = 1,
  outstandingPage = 1
) {
  return load(token, slug, async (orgId) => {
    const [can, lease] = await Promise.all([
      rights(token, orgId),
      leaseOf(token, orgId, id),
    ]);
    const path = { tenancy_id: safeId(id) };
    const itemsOn = (page: number, outstanding: boolean) =>
      can.has("tenancies.items.read")
        ? orgRequest(
            token,
            orgId,
            paginatedResponseTenancyItemPublicSchema,
            (client) =>
              tenanciesListItems({
                client,
                path,
                query: { outstanding, page, size: PAGE },
              }).unwrap()
          )
        : null;
    const [documents, checks, items, outstanding, contacts] = await Promise.all(
      [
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
        itemsOn(historyPage, false),
        itemsOn(outstandingPage, true),
        can.has("tenancies.contacts.read")
          ? contactsOf(token, orgId, lease.tenant_id)
          : null,
      ]
    );
    return {
      can,
      checks,
      documents: documents?.data ?? null,
      items,
      lease,
      outstanding,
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
    const [can, company, contacts] = await Promise.all([
      rights(token, orgId),
      companyOf(token, orgId, id),
      contactsOf(token, orgId, id),
    ]);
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
