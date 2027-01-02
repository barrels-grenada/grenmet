import type { WorkOrderAssetPublic } from "@barrelsgd/api-client";
import { FIELD } from "@/components/report-frame";
import type { PageProps, RecordProps } from "./parts";
import { assetState, MaintenanceFrame, SaveForm, TextField } from "./parts";
import { VersionedSave } from "./versioned-save";

function AssetForm({
  org,
  asset,
}: {
  org: string;
  asset?: WorkOrderAssetPublic;
}) {
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/assets`;
  const path = asset ? `${base}/${encodeURIComponent(asset.id)}` : base;
  const action = `/api/org${root}/maintenance/assets/${asset ? encodeURIComponent(asset.id) : "new"}`;
  const fields = (
    <>
      <TextField label="Name" maxLength={200} name="name" value={asset?.name} />
      {asset ? (
        <p>
          Code <strong>{asset.code}</strong>
        </p>
      ) : (
        <label className="block">
          Code
          <input
            className={FIELD}
            maxLength={24}
            name="code"
            pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]*"}
            required
          />
          <span className="text-muted-foreground">
            Up to 24 letters, digits, hyphens or underscores. Start with a
            letter or digit.
          </span>
        </label>
      )}
      <TextField label="Kind" maxLength={100} name="kind" value={asset?.kind} />
      <TextField
        label="Place"
        maxLength={200}
        name="place"
        value={asset?.place}
      />
      <label className="block">
        Note
        <textarea
          className={FIELD}
          defaultValue={asset?.note ?? ""}
          maxLength={2000}
          name="note"
          rows={3}
        />
      </label>
      {asset ? (
        <label className="block">
          State
          <select className={FIELD} defaultValue="keep" name="in_service">
            <option value="keep">Keep current state</option>
            <option value="yes">In service</option>
            <option value="no">Retired</option>
          </select>
          <span className="text-muted-foreground">
            {assetState(asset.in_service)} when this page was opened. Retiring
            stops new work and scheduled orders. Its history stays available.
          </span>
        </label>
      ) : null}
    </>
  );
  return asset ? (
    <VersionedSave
      action={action}
      back={`${path}/edit`}
      label="Save asset"
      version={asset.version}
    >
      <input
        name="original"
        type="hidden"
        value={JSON.stringify({
          name: asset.name,
          kind: asset.kind,
          place: asset.place,
          note: asset.note ?? "",
        })}
      />
      {fields}
    </VersionedSave>
  ) : (
    <SaveForm
      action={action}
      back={path}
      label="Add asset"
      once={crypto.randomUUID()}
    >
      {fields}
    </SaveForm>
  );
}

export async function NewAsset({ params }: PageProps) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/assets`;
  return (
    <MaintenanceFrame
      keys={["assets.read", "assets.create"]}
      org={org}
      path={`${base}/new`}
      read={async () => null}
      title="Add asset"
    >
      {() => <AssetForm org={org} />}
    </MaintenanceFrame>
  );
}

export async function EditAsset({ params }: RecordProps) {
  const { org, id } = await params;
  const base = `/${encodeURIComponent(org)}/assets`;
  return (
    <MaintenanceFrame
      keys={["assets.read", "assets.update"]}
      org={org}
      path={`${base}/${encodeURIComponent(id)}/edit`}
      read={(api) => api.asset(id)}
      title="Change asset"
    >
      {(asset) => <AssetForm asset={asset} org={org} />}
    </MaintenanceFrame>
  );
}
