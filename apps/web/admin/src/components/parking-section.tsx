import { listParkingAccess } from "@/lib/api";
import { parkingNoticeFor } from "@/lib/parking-form";
import { ParkingAccessPanel } from "./parking-access";

/** Loads who may use Parking. Renders nothing unless the organisation has it. */
export async function ParkingAccessSection({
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
  if (!apps.some((app) => app.app_key === "carpark" && app.enabled)) {
    return null;
  }
  const access = await listParkingAccess(accessToken, organisationId);
  return (
    <ParkingAccessPanel
      count={access.count}
      notice={parkingNoticeFor(noticeCode)}
      organisationId={organisationId}
      rows={access.data}
    />
  );
}
