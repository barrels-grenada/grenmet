import { listParkingAccess, MEMBERS_PAGE_SIZE } from "@/lib/api";
import { parkingNoticeFor, parseParkingPage } from "@/lib/parking-form";
import { ParkingAccessPanel } from "./parking-access";

/** Loads who may use Parking. Renders nothing unless the organisation has it. */
export async function ParkingAccessSection({
  accessToken,
  apps,
  noticeCode,
  organisationId,
  rawPage,
}: {
  accessToken: string;
  apps: { app_key: string; enabled: boolean }[];
  noticeCode: string | undefined;
  organisationId: string;
  rawPage: string | string[] | undefined;
}) {
  if (!apps.some((app) => app.app_key === "carpark" && app.enabled)) {
    return null;
  }
  const page = parseParkingPage(rawPage);
  const access = await listParkingAccess(accessToken, organisationId, page);
  return (
    <ParkingAccessPanel
      count={access.count}
      notice={parkingNoticeFor(noticeCode)}
      organisationId={organisationId}
      page={page}
      pageSize={MEMBERS_PAGE_SIZE}
      rows={access.data}
    />
  );
}
