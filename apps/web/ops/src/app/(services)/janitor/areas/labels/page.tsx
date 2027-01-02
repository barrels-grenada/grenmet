import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@barrelsgd/ui/components/ui/alert";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { NeedsAccess } from "@/components/access/needs-access";
import { JanitorHeader, SiteSwitcher } from "@/components/janitorial/portal";
import type { AreaLabel } from "@/components/janitorial/qr-labels";
import { QrLabelSheet } from "@/components/janitorial/qr-labels";
import {
  getJanitorialAccess,
  getJanitorialAreaQr,
  getJanitorialCatalogue,
} from "@/db/janitorial/queries";
import { env } from "@/lib/env";
import {
  filterAreas,
  flattenAreas,
  siteParam,
} from "@/lib/janitorial/catalogue";
import { pooled } from "@/lib/janitorial/pooled";
import { labelLink, qrMatrix } from "@/lib/janitorial/qr";

export const metadata: Metadata = {
  title: "Janitorial QR labels",
  description: "Printable QR check-in labels for GAA cleaning areas.",
};

export const dynamic = "force-dynamic";

// The API signs one area at a time.
const SIGNED_AT_ONCE = 8;

export default async function JanitorLabelsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const site = siteParam(params.site);
  // Failures propagate to service-error.tsx, which reports them and offers retry.
  const access = await getJanitorialAccess();
  if (!access.canView) {
    return (
      <NeedsAccess
        ask="Ask a Janitorial administrator for a janitorial role. Field staff use the janitor app."
        module="Janitor"
      />
    );
  }
  if (!access.canManageShifts) {
    return (
      <NeedsAccess
        ask="Labels are printed by cleaning supervisors. Ask a Janitorial administrator for the right to manage shifts."
        module="Janitor labels"
      />
    );
  }
  const catalogue = await getJanitorialCatalogue(site);
  const buildings = catalogue.buildings.filter((value) => value.active);
  // One building at a time: that is how labels are put up.
  const building =
    buildings.find((value) => String(value.id) === params.building) ??
    buildings[0];
  const rows = building
    ? filterAreas(flattenAreas(buildings), { building: String(building.id) })
    : [];
  const labels: AreaLabel[] = await pooled(
    rows,
    SIGNED_AT_ONCE,
    async (row) => {
      const signed = await getJanitorialAreaQr(row.id);
      return {
        buildingName: row.buildingName,
        code: row.code,
        id: row.id,
        name: row.name,
        qr: qrMatrix(labelLink(signed.path, env.JANITOR_APP_URL)),
      };
    }
  );

  return (
    <div className="space-y-6">
      <JanitorHeader
        actions={
          <SiteSwitcher
            current={site}
            href={(code) => `/janitor/areas/labels?site=${code}`}
          />
        }
        crumbs={[
          { href: `/janitor?site=${site}`, label: "Janitorial" },
          { href: `/janitor/areas?site=${site}`, label: "Areas" },
        ]}
        title="QR labels"
      >
        Each label opens its area in the Janitor app.
      </JanitorHeader>

      {env.JANITOR_APP_URL ? null : (
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>Do not put these labels up yet</AlertTitle>
          <AlertDescription>
            This portal does not know the address of the Janitor app
            (JANITOR_APP_URL). The labels work with Scan in the app, but not
            with the camera of a phone.
          </AlertDescription>
        </Alert>
      )}

      <form
        aria-label="Choose labels"
        autoComplete="off"
        className="flex flex-wrap items-end gap-3"
        method="get"
      >
        <input name="site" type="hidden" value={site} />
        <div className="space-y-2">
          <Label htmlFor="labels-building">Building</Label>
          <NativeSelect
            defaultValue={building ? String(building.id) : undefined}
            id="labels-building"
            name="building"
          >
            {buildings.map((value) => (
              <NativeSelectOption key={value.id} value={String(value.id)}>
                {value.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline">
          Show labels
        </Button>
      </form>

      <QrLabelSheet labels={labels} />
    </div>
  );
}
