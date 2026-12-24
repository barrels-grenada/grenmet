import type { TenancyHandoverPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import {
  CheckFacts,
  CheckForm,
  CheckLines,
  Confirm,
} from "@/components/tenancies/check";
import { Choice } from "@/components/tenancies/fields";
import { loadChecks } from "@/lib/tenancies/data";
import { CHECK_WORDS, running } from "@/lib/tenancies/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Hand-over checks" };

type Data = Extract<
  Awaited<ReturnType<typeof loadChecks>>,
  { kind: "ok" }
>["data"];

/** The check that can be started now, or why not. */
function Start({ api, data }: Readonly<{ api: string; data: Data }>) {
  const { can, checks, lease, lists } = data;
  if (!(running(lease) && can.has("tenancies.handovers.create"))) return null;
  const [moveIn] = checks.filter(({ kind }) => kind === "move-in");
  if (!moveIn) {
    const [only] = lists.length === 1 ? lists : [];
    return lists.length === 0 ? (
      <p>There is no check list yet. A colleague has to make one first.</p>
    ) : (
      <KeptForm action={`${api}/check-start`} className="max-w-xl">
        <input name="kind" type="hidden" value="move-in" />
        <Choice
          hint={
            only
              ? "The only list there is. The move-out check uses it too."
              : "The move-out check uses the same list."
          }
          label="List for the move-in check"
          name="template_id"
          options={lists.map(({ id, lines, name }) => [
            id,
            `${name} (${lines.length === 1 ? "1 item" : `${lines.length} items`})`,
          ])}
          value={only?.id}
        />
        <button className={BUTTON} type="submit">
          Start the move-in check
        </button>
      </KeptForm>
    );
  }
  if (!moveIn.confirmed_at || checks.length > 1) return null;
  return (
    <KeptForm action={`${api}/check-start`}>
      <input name="kind" type="hidden" value="move-out" />
      <p>The move-out check starts with the items of the move-in check.</p>
      <button className={BUTTON} type="submit">
        Start the move-out check
      </button>
    </KeptForm>
  );
}

function Check({
  api,
  check,
  data: { can, lease, me, people },
}: Readonly<{ api: string; check: TenancyHandoverPublic; data: Data }>) {
  const open = running(lease) && !check.confirmed_at;
  const own = check.recorded_by === me.user_id;
  const confirms = open && can.has("tenancies.handovers.confirm");
  return (
    <section aria-labelledby={check.id} className="space-y-3">
      <h2 className="text-lg font-semibold" id={check.id}>
        {CHECK_WORDS[check.kind]}
      </h2>
      <CheckFacts check={check} open={open} />
      {open && can.has("tenancies.handovers.update") ? (
        <CheckForm api={api} check={check} key={check.revision} />
      ) : (
        <CheckLines check={check} />
      )}
      {confirms && own ? (
        <p>You recorded the conditions, so a colleague has to confirm them.</p>
      ) : null}
      {confirms && !own && check.revision > 0 ? (
        <Confirm api={api} check={check} name={me.name} people={people} />
      ) : null}
    </section>
  );
}

export default async function ChecksPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const page = `/${encodeURIComponent(org)}/tenancies/${encodeURIComponent(id)}`;
  const api = `/api/org${page}`;
  return (
    <ReportFrame
      load={(token) => loadChecks(token, org, id)}
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/${id}/check`}
      title="hand-over checks"
      what="The hand-over checks"
    >
      {(data) => (
        <>
          <a className={LINK} href={page}>
            The tenancy
          </a>
          <h1 className="text-2xl font-semibold">Hand-over checks</h1>
          <p className="break-words">
            {data.lease.unit_code} {data.lease.unit_name},{" "}
            {data.lease.company_name}
          </p>
          {data.checks.map((check) => (
            <Check api={api} check={check} data={data} key={check.id} />
          ))}
          <Start api={api} data={data} />
          {data.checks.length === 0 && !running(data.lease) ? (
            <p>A check can start once the tenancy has started.</p>
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
