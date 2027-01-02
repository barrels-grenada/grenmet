import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { Choice, Text } from "@/components/tenancies/fields";
import { longDay } from "@/lib/report-format";
import { loadDraft } from "@/lib/tenancies/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Draft a tenancy" };

const known = (options: [string, string][], id?: string) =>
  options.some(([option]) => option === id) ? id : undefined;

type Data = Extract<
  Awaited<ReturnType<typeof loadDraft>>,
  { kind: "ok" }
>["data"];

function DraftForm({
  action,
  before,
  companies,
  units,
}: Readonly<{ action: string } & Omit<Data, "can">>) {
  const company = companies.map((one): [string, string] => [
    one.id,
    one.company_name,
  ]);
  const unit = units.map((one): [string, string] => [
    one.id,
    `${one.code} ${one.name}${one.present_tenant ? `, now ${one.present_tenant}` : ""}`,
  ]);
  const from = before
    ? `From the tenancy that ends on ${longDay(before.end_date)}.`
    : undefined;
  const source = (found: string | undefined, problem: string) =>
    before && !found ? problem : from;
  const theCompany = known(company, before?.tenant_id);
  const theUnit = known(unit, before?.unit_id);
  return (
    <KeptForm
      action={action}
      className="max-w-xl"
      comesBack
      draftKey={before?.id}
      key={before?.id}
      once={randomUUID()}
    >
      <Choice
        hint={source(
          theCompany,
          "The company of the tenancy before is not active."
        )}
        label="Company"
        name="tenant_id"
        options={company}
        value={theCompany}
      />
      <Choice
        hint={source(theUnit, "The unit of the tenancy before is not in use.")}
        label="Unit"
        name="unit_id"
        options={unit}
        value={theUnit}
      />
      <Text
        hint={from && `${from} The unit is free from that day.`}
        label="Start date"
        name="start_date"
        type="date"
        value={before?.end_date}
      />
      <Text
        hint="The first day the unit is free again. A new tenancy can start on it."
        label="End date"
        name="end_date"
        type="date"
      />
      <Text
        hint={from ?? "As agreed. Write 0 when no notice was agreed."}
        label="Notice in days"
        name="notice_days"
        type="number"
        value={before ? String(before.notice_days ?? 0) : undefined}
      />
      {before ? (
        <p>
          Look at every field before you save: the new agreement may say
          something else.
        </p>
      ) : null}
      <p>
        A draft cannot be changed. If something is wrong, make a new one and
        leave this one a draft.
      </p>
      <button className={BUTTON} type="submit">
        Save the draft
      </button>
    </KeptForm>
  );
}

export default async function DraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const { org } = await params;
  const { after } = await searchParams;
  const base = `/${encodeURIComponent(org)}/tenancies`;
  return (
    <ReportFrame
      load={(token) =>
        loadDraft(token, org, typeof after === "string" ? after : undefined)
      }
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/new`}
      title="draft a tenancy"
      what="The units and companies"
    >
      {({ can, ...data }) => (
        <>
          <a className={LINK} href={base}>
            Tenants
          </a>
          <h1 className="text-2xl font-semibold">Draft a tenancy</h1>
          {can.has("tenancies.leases.create") ? (
            <DraftForm action={`/api/org${base}/register/draft`} {...data} />
          ) : (
            <p>Drafting is not part of your role. Ask an administrator.</p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
