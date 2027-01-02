import type { TenancyUnitListing } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { Choice, Text, Tick } from "@/components/tenancies/fields";
import { Find } from "@/components/tenancies/find";
import { loadUnits } from "@/lib/tenancies/data";
import { UNIT_WORDS } from "@/lib/tenancies/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Units" };

/** Beyond this many the page asks for a search. */
const MOST = 50;

function UnitFields({
  unit,
  units,
}: Readonly<{ unit?: TenancyUnitListing; units: TenancyUnitListing[] }>) {
  const shown = unit !== undefined;
  return (
    <>
      <Text
        label="Code"
        most={40}
        name="code"
        shown={shown}
        value={unit?.code}
      />
      <Text
        label="Name"
        most={160}
        name="name"
        shown={shown}
        value={unit?.name}
      />
      <Choice
        label="Kind"
        name="kind"
        options={Object.entries(UNIT_WORDS)}
        shown={shown}
        value={unit?.kind}
      />
      <Text
        label="Site"
        most={120}
        name="site"
        options={units.map(({ site }) => site)}
        shown={shown}
        value={unit?.site}
      />
      <Text
        label="Where it is"
        most={200}
        name="place"
        options={units.map(({ place }) => place)}
        shown={shown}
        value={unit?.place}
      />
      <Text
        label="Size in square metres"
        most={11}
        name="size_m2"
        optional
        shown={shown}
        value={unit?.size_m2?.toString()}
      />
      {unit ? (
        <Tick
          label="It can be rented out"
          name="in_use"
          on={unit.in_use ?? true}
        />
      ) : null}
    </>
  );
}

function Unit({
  api,
  can,
  unit,
  units,
}: Readonly<{
  api: string;
  can: ReadonlySet<string>;
  unit: TenancyUnitListing;
  units: TenancyUnitListing[];
}>) {
  return (
    <li className="space-y-2 py-4">
      <h2 className="text-lg font-semibold break-words">
        {unit.code} {unit.name}
      </h2>
      <p className="break-words">
        {UNIT_WORDS[unit.kind]}, {unit.site}, {unit.place}
        {unit.size_m2 ? `, ${unit.size_m2} m²` : ""}
      </p>
      <p className="break-words">
        {unit.present_tenant
          ? `Rented by ${unit.present_tenant}`
          : "Free today"}
        {unit.in_use ? "" : ". Not for rent now"}
      </p>
      {can.has("tenancies.units.update") ? (
        <Fold title="Change it">
          <KeptForm action={`${api}/unit-edit`} className={CARD} comesBack>
            <input name="record" type="hidden" value={unit.id} />
            <UnitFields unit={unit} units={units} />
            <button className={BUTTON} type="submit">
              Save the unit
            </button>
          </KeptForm>
        </Fold>
      ) : null}
      {can.has("tenancies.units.delete") && !unit.present_tenant ? (
        <Fold title="Remove it">
          <KeptForm action={`${api}/unit-remove`} className={CARD}>
            <input name="unit_id" type="hidden" value={unit.id} />
            <p>
              Only a unit that never had a tenancy can be removed. Another one
              can be taken out of use under “Change it”.
            </p>
            <button className={BUTTON} type="submit">
              Remove {unit.code}
            </button>
          </KeptForm>
        </Fold>
      ) : null}
    </li>
  );
}

export default async function UnitsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { org } = await params;
  const asked = (await searchParams).q;
  const q = typeof asked === "string" ? asked.trim().slice(0, 120) : "";
  const base = `/${encodeURIComponent(org)}/tenancies`;
  const api = `/api/org${base}/register`;
  return (
    <ReportFrame
      load={(token) => loadUnits(token, org, q || undefined)}
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/units`}
      title="units"
      what="The units"
    >
      {({ can, page }) => (
        <>
          <a className={LINK} href={base}>
            Tenants
          </a>
          <h1 className="text-2xl font-semibold">Units</h1>
          <Find
            action={`${base}/units`}
            label="Code, name, place or tenant"
            q={q}
          />
          {can.has("tenancies.units.create") ? (
            <Fold title="Add a unit">
              <KeptForm
                action={`${api}/unit-new`}
                className={`${CARD} max-w-xl`}
                comesBack
              >
                <UnitFields units={page.data} />
                <button className={BUTTON} type="submit">
                  Add the unit
                </button>
              </KeptForm>
            </Fold>
          ) : null}
          {page.data.length === 0 ? <p>No units here.</p> : null}
          {page.count > MOST ? (
            <p>
              The first {MOST} of {page.count}. Search to find another one.
            </p>
          ) : null}
          <ul className="max-w-xl divide-y">
            {page.data.slice(0, MOST).map((unit) => (
              <Unit
                api={api}
                can={can}
                key={unit.id}
                unit={unit}
                units={page.data}
              />
            ))}
          </ul>
        </>
      )}
    </ReportFrame>
  );
}
