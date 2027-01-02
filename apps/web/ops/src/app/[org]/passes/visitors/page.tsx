import { TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { Pages, pageNumber } from "@/components/tickets/parts";
import { loadVisitors } from "@/lib/passes/data";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Visitors" };

const HOURS = [1, 2, 3, 4, 6, 8, 12, 24];

function Field({
  hint,
  label,
  list,
  name,
}: Readonly<{ hint?: string; label: string; list?: string; name: string }>) {
  return (
    <label className="block">
      {label}
      <input
        autoComplete="off"
        className={FIELD}
        list={list}
        maxLength={160}
        name={name}
        required
      />
      {hint ? <span className="text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function NewVisitor({
  api,
  names,
}: Readonly<{ api: string; names: string[] }>) {
  return (
    <section aria-labelledby="new" className="space-y-3">
      <h2 className="text-lg font-semibold" id="new">
        Issue a visitor pass
      </h2>
      <KeptForm
        action={api}
        className="max-w-xl space-y-4"
        comesBack
        once={crypto.randomUUID()}
      >
        <Field label="Name of the visitor" name="visitor" />
        <Field label="Company" name="company" />
        <datalist id="colleagues">
          {names.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Field
          hint="Choose a colleague, or write another name."
          label="Comes to see"
          list="colleagues"
          name="host"
        />
        <Field
          hint="Stays with the visitor all the time."
          label="Escort"
          list="colleagues"
          name="escort"
        />
        <label className="block">
          How long
          <select className={FIELD} defaultValue="" name="hours" required>
            <option value="">Choose…</option>
            {HOURS.map((hours) => (
              <option key={hours} value={hours}>
                {hours === 1 ? "1 hour" : `${hours} hours`} from now
              </option>
            ))}
          </select>
        </label>
        <button className={BUTTON} type="submit">
          Issue the visitor pass
        </button>
      </KeptForm>
    </section>
  );
}

export default async function VisitorsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { org } = await params;
  const page = pageNumber((await searchParams).page);
  const now = Date.now();
  const base = `/${encodeURIComponent(org)}/passes`;
  const api = `/api/org${base}/visitors`;
  return (
    <ReportFrame
      load={(token) => loadVisitors(token, org, page)}
      org={org}
      part="Passes"
      path={`/${org}/passes/visitors`}
      title="visitors"
      what="Visitor passes"
    >
      {({ can, names, out }) => (
        <>
          <a className={LINK} href={base}>
            Passes
          </a>
          <h1 className="text-2xl font-semibold">Visitors</h1>
          <section aria-labelledby="out" className="space-y-2">
            <h2 className="text-lg font-semibold" id="out">
              Passes that are out
            </h2>
            {out.data.length === 0 ? <p>No passes on this page.</p> : null}
            <ul className="divide-y">
              {out.data.map((visit) => {
                const late = Date.parse(visit.valid_until) <= now;
                return (
                  <li className="space-y-2 py-4" key={visit.id}>
                    <h3 className="font-semibold break-words">
                      {visit.visitor}, {visit.company}
                    </h3>
                    <p className="flex items-center gap-1.5">
                      {late ? (
                        <TriangleAlert
                          aria-hidden="true"
                          className="size-4 shrink-0"
                        />
                      ) : null}
                      {late ? "Late, was valid until" : "Valid until"}{" "}
                      {when(visit.valid_until)}
                    </p>
                    <p className="break-words">
                      Comes to see {visit.host}. Escort: {visit.escort}.
                    </p>
                    {can.has("passes.visitors.return") ? (
                      <KeptForm
                        action={`${api}/${encodeURIComponent(visit.id)}?page=${page}`}
                      >
                        <button className={LINK} type="submit">
                          The pass is back
                          <span className="sr-only">: {visit.visitor}</span>
                        </button>
                      </KeptForm>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <Pages
              address={(next) => `${base}/visitors?page=${next}`}
              count={out.count}
              page={page}
              size={out.size}
            />
          </section>
          {can.has("passes.visitors.issue") ? (
            <NewVisitor api={api} names={names} />
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
