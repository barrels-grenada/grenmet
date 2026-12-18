import "server-only";

import {
  analyticsOrgDashboard,
  analyticsOrgSetDashboardSwitch,
} from "@barrelsgd/api-client";
import { orgClient } from "./org-rewards";

/**
 * Organisation analytics dashboard (ADR-0075, #3997). Every call acts for one
 * organisation, sent in `X-Barrels-Organisation`; the API checks membership,
 * role, the `analytics` entitlement and the view key. Totals only, no people.
 */

export function getDashboard(
  token: string,
  organisationId: string,
  range: { start: string; end: string }
) {
  return analyticsOrgDashboard({
    client: orgClient(token, organisationId),
    query: range,
  }).unwrap();
}

export function setDashboardSwitch(
  token: string,
  organisationId: string,
  enabled: boolean
) {
  return analyticsOrgSetDashboardSwitch({
    body: { enabled },
    client: orgClient(token, organisationId),
  }).unwrap();
}
