import type { Metadata } from "next";
import { KeyFields } from "@/components/fleet/key-steps";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { KEY_CONFLICT, loadKeyForm } from "@/lib/fleet/keys";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Add a key" };

export default async function NewKeyPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/keys`;
  return (
    <ReportFrame
      load={(token) => loadKeyForm(token, org)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/keys/new`}
      title="add a key"
      what="The keys"
      words={{ "key-new": { conflict: KEY_CONFLICT } }}
    >
      {({ can, vehicles }) => (
        <>
          <a className={LINK} href={base}>
            All keys
          </a>
          <h1 className="text-2xl font-semibold">Add a key</h1>
          {can.has("fleet.keys.write") ? (
            <KeptForm action={`/api/org${base}`} className="max-w-xl space-y-4">
              <label className="block">
                Number
                <input
                  className={FIELD}
                  maxLength={40}
                  name="number"
                  required
                />
                <span className="text-muted-foreground">
                  As it is stamped on the key. Every copy has its own number,
                  and it cannot be changed later.
                </span>
              </label>
              <KeyFields
                item={null}
                seesPlaces={can.has("fleet.key_places.read")}
                vehicles={vehicles}
              />
              <button className={BUTTON} type="submit">
                Add the key
              </button>
            </KeptForm>
          ) : (
            <p>Adding keys is not part of your role. Ask an administrator.</p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
