import { listScanAccess } from "@/lib/api";
import { scanNoticeFor } from "@/lib/scan-form";
import { ScanAccessPanel } from "./scan-access";

/** Loads the Barrels Scan roster and renders the panel. Renders nothing unless the
 * organisation has Barrels Scan turned on. */
export async function ScanAccessSection({
  accessToken,
  apps,
  noticeCode,
  organisationId,
}: {
  accessToken: string;
  apps: { app_key: string; enabled: boolean }[];
  noticeCode: string | undefined;
  organisationId: string;
}) {
  if (!apps.some((app) => app.app_key === "ticketing" && app.enabled)) {
    return null;
  }
  const access = await listScanAccess(accessToken, organisationId);
  return (
    <ScanAccessPanel
      count={access.count}
      notice={scanNoticeFor(noticeCode)}
      organisationId={organisationId}
      rows={access.data}
    />
  );
}
