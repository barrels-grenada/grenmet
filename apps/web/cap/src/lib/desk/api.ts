import "server-only";
import type {
  CapAlertImportRequest,
  CapEscalationCreate,
  CapLifecycleState,
  CapProfileDraftRequest,
  CapProfileSave,
} from "@barrelsgd/api-client";
import {
  capAlertListPublicSchema,
  capAlertPublicSchema,
  capAuditEventListPublicSchema,
  capCatalogsPublicSchema,
  capDeliveryViewPublicSchema,
  capDisseminationLogPublicSchema,
  capEscalationLookupSchema,
  capEscalationPublicSchema,
  capFeedImportPublicSchema,
  capGetHazardProfilesResponseSchema,
  capGetIbfMatrixResponseSchema,
  capGetIntegrationsResponseSchema,
  capPredefinedAreaPublicSchema,
  capProfilePublicSchema,
  capSettingsPublicSchema,
  capStatisticsPublicSchema,
  capSuggestIbfResponseSchema,
  gmsCataloguePublicSchema,
  productAccessCurrentSchema,
  publishedProductsSchema,
} from "@barrelsgd/api-client";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { z } from "zod";
import { getAuthConfig } from "./auth-config";
import type { StatisticsFilter } from "./statistics-query";
import { statisticsQueryString } from "./statistics-query";

/**
 * Server-side reads for the warning desk with the signed-in forecaster's
 * staff token. Never cached: a warning desk must show what is true now.
 */
function read<T>(
  accessToken: string,
  path: string,
  parser: { parse: (value: unknown) => T }
): Promise<T> {
  return authApiFetch(getAuthConfig(), path, parser, {
    accessToken,
    cache: "no-store",
  });
}

export const BOARD_PAGE_SIZE = 50;
/** Far more warnings than are ever in force together. */
const IN_FORCE_SIZE = 200;

/** A staff write with the forecaster's token. Never cached. */
function write<T>(
  accessToken: string,
  path: string,
  body: unknown,
  parser: { parse: (value: unknown) => T }
): Promise<T> {
  return authApiFetch(getAuthConfig(), path, parser, {
    accessToken,
    body,
    cache: "no-store",
    method: "POST",
  });
}

/**
 * Imports one CAP document from pasted XML or a public https address. The
 * API keeps the alert as a draft flagged as imported; it never publishes it.
 */
export function importAlert(accessToken: string, body: CapAlertImportRequest) {
  return write(accessToken, "/cap/alerts/import", body, capAlertPublicSchema);
}

export function listAlerts(
  accessToken: string,
  lifecycleState?: CapLifecycleState
) {
  const query = new URLSearchParams({
    page: "1",
    size: String(BOARD_PAGE_SIZE),
  });
  if (lifecycleState) query.set("lifecycle_state", lifecycleState);
  return read(accessToken, `/cap/alerts?${query}`, capAlertListPublicSchema);
}

/**
 * The published warnings in force, with their total. Cancel messages stay
 * published for good, so the newest published messages are not the same list.
 */
export function listInForce(accessToken: string) {
  const query = new URLSearchParams({
    exclude_cancel: "true",
    lifecycle_state: "PUBLISHED",
    page: "1",
    size: String(IN_FORCE_SIZE),
  });
  return read(accessToken, `/cap/alerts?${query}`, capAlertListPublicSchema);
}

/** How many self-approved warnings still wait for a colleague's review (server count). */
export async function countReviewPending(accessToken: string) {
  const query = new URLSearchParams({
    page: "1",
    review_pending: "true",
    size: "1",
  });
  const list = await read(
    accessToken,
    `/cap/alerts?${query}`,
    capAlertListPublicSchema
  );
  return list.count;
}

export function getAlert(accessToken: string, alertId: string) {
  return read(
    accessToken,
    `/cap/alerts/${encodeURIComponent(alertId)}`,
    capAlertPublicSchema
  );
}

/** The CAP XML of one alert, any status. The caller streams the body on. */
export function getAlertXml(accessToken: string, alertId: string) {
  return authApiFetchResponse(
    getAuthConfig(),
    `/cap/alerts/${encodeURIComponent(alertId)}/xml`,
    { accessToken, cache: "no-store" }
  );
}

/** Newest first; the desk reads it for schema-mismatch notices and the trail. */
export function getAlertAudit(accessToken: string, alertId: string) {
  const query = new URLSearchParams({
    page: "1",
    size: "50",
    alert_id: alertId,
  });
  return read(
    accessToken,
    `/cap/audit?${query}`,
    capAuditEventListPublicSchema
  );
}

/** Per-channel delivery status of one alert (read-only; no recipients, no provider text). */
export function getAlertDelivery(accessToken: string, alertId: string) {
  return read(
    accessToken,
    `/cap/alerts/${alertId}/delivery`,
    capDeliveryViewPublicSchema
  );
}

/** Who was told about one published alert, by hand (read-only; the automatic channels are in delivery). */
export function getAlertDissemination(accessToken: string, alertId: string) {
  return read(
    accessToken,
    `/cap/alerts/${encodeURIComponent(alertId)}/dissemination`,
    capDisseminationLogPublicSchema
  );
}

/** The global audit trail, newest first, optionally for one alert. */
export function listAuditEvents(
  accessToken: string,
  {
    alertId,
    page,
    size,
  }: { alertId: string | null; page: number; size: number }
) {
  const query = new URLSearchParams({ page: String(page), size: String(size) });
  if (alertId) query.set("alert_id", alertId);
  return read(
    accessToken,
    `/cap/audit?${query}`,
    capAuditEventListPublicSchema
  );
}

/** Saved predefined areas (any staff member may read them). */
export function listPredefinedAreas(accessToken: string) {
  return read(
    accessToken,
    "/cap/areas/predefined",
    z.array(capPredefinedAreaPublicSchema)
  );
}

/** Configured external CAP feed sources. */
export function listFeeds(accessToken: string) {
  return read(accessToken, "/cap/feeds", z.array(capFeedImportPublicSchema));
}

/** Channel configuration and recent job events. Read-only; never a delivery claim. */
export function getIntegrations(accessToken: string) {
  return read(
    accessToken,
    "/cap/integrations",
    capGetIntegrationsResponseSchema
  );
}

export function getGmsCatalogue(accessToken: string) {
  return read(accessToken, "/cap/gms-catalogue", gmsCataloguePublicSchema);
}

export function getCatalogs(accessToken: string) {
  return read(accessToken, "/cap/catalogs", capCatalogsPublicSchema);
}

/** Every saved hazard profile version; used here for the hazard picker. */
export function listHazardProfiles(accessToken: string) {
  return read(
    accessToken,
    "/cap/hazard-profiles",
    capGetHazardProfilesResponseSchema
  );
}

/** The impact matrix a hazard kind uses: its own approved grid, or WMO's. */
export function getIbfMatrix(accessToken: string, kind: string) {
  const query = new URLSearchParams({ kind });
  return read(
    accessToken,
    `/cap/ibf/matrix?${query}`,
    capGetIbfMatrixResponseSchema
  );
}

/** Advice only: the colour and starting wording for one likelihood and impact. */
export function suggestIbf(
  accessToken: string,
  params: { impact: string; kind: string; likelihood: string; subtype?: string }
) {
  const query = new URLSearchParams({
    impact: params.impact,
    kind: params.kind,
    likelihood: params.likelihood,
  });
  if (params.subtype) query.set("subtype", params.subtype);
  return read(
    accessToken,
    `/cap/ibf/suggest?${query}`,
    capSuggestIbfResponseSchema
  );
}

export function getSettings(accessToken: string) {
  return read(accessToken, "/cap/settings", capSettingsPublicSchema);
}

/**
 * Approves one draft profile version. The API refuses the author's own
 * version (a different reviewer must approve) and any version with
 * `approval_errors`; the desk shows those refusals as they come back.
 */
export function approveHazardProfile(accessToken: string, profileId: string) {
  return write(
    accessToken,
    `/cap/hazard-profiles/${encodeURIComponent(profileId)}/approve`,
    undefined,
    capProfilePublicSchema
  );
}

/**
 * Saves a new draft version of one hazard profile key. `baseVersion` is the
 * version the editor started from (0 for a new key); the API refuses the save
 * if someone else has saved a newer version in the meantime. Approved versions
 * are never changed: the result is always a draft that needs approval.
 */
export function saveHazardProfileVersion(
  accessToken: string,
  key: string,
  body: CapProfileSave
) {
  return write(
    accessToken,
    `/cap/hazard-profiles/${encodeURIComponent(key)}/versions`,
    body,
    capProfilePublicSchema
  );
}

/**
 * Starts a warning draft from an approved profile version. Creates an alert
 * draft only: nothing is submitted, approved, published or sent.
 */
export function draftAlertFromHazardProfile(
  accessToken: string,
  profileId: string,
  body: CapProfileDraftRequest
) {
  return write(
    accessToken,
    `/cap/hazard-profiles/${encodeURIComponent(profileId)}/draft`,
    body,
    capAlertPublicSchema
  );
}

/** Current published GMS products (in force, not withdrawn). Staff may read them. */
export function listPublishedProducts(accessToken: string) {
  return read(
    accessToken,
    "/wxproducts/public/products",
    publishedProductsSchema
  );
}

/**
 * Which GMS product kinds the signed-in account may author (grade policy). The
 * raise form needs this for each alert; the API checks it again on raise.
 */
export function getProductAccess(accessToken: string) {
  return read(accessToken, "/hr/product-access/me", productAccessCurrentSchema);
}

/** Which open or published warning, if any, was raised from one GMS alert. */
export function getEscalation(accessToken: string, productId: string) {
  const query = new URLSearchParams({ product_id: productId });
  return read(
    accessToken,
    `/cap/escalations?${query}`,
    capEscalationLookupSchema
  );
}

/**
 * Raises one saved GMS alert to a CAP warning draft. A repeat raise returns the
 * open draft that already exists (`created: false`), so a double click is safe.
 */
export function raiseEscalation(
  accessToken: string,
  body: CapEscalationCreate
) {
  return write(
    accessToken,
    "/cap/escalations",
    body,
    capEscalationPublicSchema
  );
}

/** Published-warning counts by hazard, colour, parish and month. */
export function getStatistics(accessToken: string, filter: StatisticsFilter) {
  return read(
    accessToken,
    `/cap/statistics${statisticsQueryString(filter)}`,
    capStatisticsPublicSchema
  );
}

/** The same counts as a CSV download. The caller streams the body on. */
export function exportStatisticsCsv(
  accessToken: string,
  filter: StatisticsFilter
) {
  return authApiFetchResponse(
    getAuthConfig(),
    `/cap/statistics/export.csv${statisticsQueryString(filter)}`,
    { accessToken, cache: "no-store" }
  );
}
