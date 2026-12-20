import "server-only";

import { auditListAdminAuditEntriesResponseSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import type { AuditFilters } from "@/lib/audit-form";
import { auditApiQuery } from "@/lib/audit-form";
import { getAuthConfig } from "@/lib/auth-config";

// Global audit log (apps/api/fastapi/src/audit, ADR-0070 decision 5). Needs the
// audit.entries.read permission; superusers pass. FastAPI owns the keyset, the
// filters and the masking. This app only renders what comes back.

/** One keyset page. Pass the previous page's `next_cursor` back as `cursor`. */
export function listAuditEntries(
  accessToken: string,
  filters: AuditFilters,
  cursor: string | undefined
) {
  const params = auditApiQuery(filters, cursor);
  return authApiFetch(
    getAuthConfig(),
    `/audit/admin/entries?${params}`,
    auditListAdminAuditEntriesResponseSchema,
    { accessToken }
  );
}

/** The newest entries since an instant (the overview's "last hour"). No filters, one page. */
export function listAuditEntriesSince(
  accessToken: string,
  since: Date,
  limit: number
) {
  const params = new URLSearchParams({
    created_from: since.toISOString(),
    limit: String(limit),
  });
  return authApiFetch(
    getAuthConfig(),
    `/audit/admin/entries?${params}`,
    auditListAdminAuditEntriesResponseSchema,
    { accessToken }
  );
}
