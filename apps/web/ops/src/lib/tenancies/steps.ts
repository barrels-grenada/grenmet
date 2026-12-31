import "server-only";

import {
  tenanciesActivateLease,
  tenanciesAttachDocument,
  tenanciesConfirmHandover,
  tenanciesEndLease,
  tenanciesGiveNoticeLease,
  tenanciesIssueItem,
  tenanciesLoseItem,
  tenanciesReturnItem,
  tenanciesStartHandover,
  tenanciesUpdateHandover,
  tenanciesWithdrawDocument,
  tenancyDocumentPublicSchema,
  tenancyHandoverPublicSchema,
  tenancyItemPublicSchema,
  tenancyPublicSchema,
} from "@barrelsgd/api-client";
import { safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import type {
  checkConfirmSchema,
  checkSaveSchema,
  checkStartSchema,
  documentSchema,
  endSchema,
  itemBackSchema,
  itemLostSchema,
  itemSchema,
  nothingSchema,
  withdrawSchema,
} from "@/lib/tenancies/inputs";
import type { Register } from "@/lib/tenancies/save";
import { save } from "@/lib/tenancies/save";

const leasePage = (id: string) => `/${encodeURIComponent(id)}`;
const checkPage = (id: string) => `${leasePage(id)}/check`;

export const startTenancy: Register<typeof nothingSchema> = (token, slug, id) =>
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

export const giveNotice: Register<typeof nothingSchema> = (token, slug, id) =>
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

export const endTenancy: Register<typeof endSchema> = (token, slug, id, body) =>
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

export const addDocument: Register<typeof documentSchema> = (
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

export const withdrawDocument: Register<typeof withdrawSchema> = (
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

export const handOut: Register<typeof itemSchema> = (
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

export const itemBack: Register<typeof itemBackSchema> = (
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

export const itemLost: Register<typeof itemLostSchema> = (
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

export const startCheck: Register<typeof checkStartSchema> = (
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

export const saveCheck: Register<typeof checkSaveSchema> = (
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

export const confirmCheck: Register<typeof checkConfirmSchema> = (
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
