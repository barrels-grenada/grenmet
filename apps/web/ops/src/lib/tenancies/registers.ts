import "server-only";

import {
  tenanciesCreateLease,
  tenanciesCreateTemplate,
  tenanciesCreateTenant,
  tenanciesCreateUnit,
  tenanciesDeleteUnit,
  tenanciesUpdateContacts,
  tenanciesUpdateTenant,
  tenanciesUpdateUnit,
  tenancyContactsSchema,
  tenancyPublicSchema,
  tenancyTemplatePublicSchema,
  tenancyTenantPublicSchema,
  tenancyUnitPublicSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { OpsApiError, orgRequest } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { write } from "@/lib/org-calls";
import { companiesOf, rights, unitsOf } from "@/lib/tenancies/data";
import type {
  changeCompanySchema,
  changeUnitSchema,
  contactsSchema,
  draftSchema,
  listSchema,
  newCompanySchema,
  newUnitSchema,
  removeSchema,
} from "@/lib/tenancies/inputs";
import type { Register } from "@/lib/tenancies/save";
import { CONFLICT, done, save } from "@/lib/tenancies/save";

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
