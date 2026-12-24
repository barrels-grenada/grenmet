import { TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadVisitors, PASS_CONFLICT } from "@/lib/passes/data";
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
      <KeptForm action={api} className="max-w-xl space-y-4">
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
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/passes`;
  const api = `/api/org${base}/visitors`;
  const conflict = { conflict: PASS_CONFLICT };
  return (
    <ReportFrame
      load={(token) => loadVisitors(token, org)}
      org={org}
      part="Passes"
      path={`/${org}/passes/visitors`}
      title="visitors"
      what="Visitor passes"
      words={{ "visitor-new": conflict, "visitor-return": conflict }}
    >
      {({ can, count, late, names, out }) => (
        <>
          <a className={LINK} href={base}>
            Passes
          </a>
          <h1 className="text-2xl font-semibold">Visitors</h1>
          <section aria-labelledby="out" className="space-y-2">
            <h2 className="text-lg font-semibold" id="out">
              Passes that are out
            </h2>
            {out.length === 0 ? <p>No visitor pass is out.</p> : null}
            {count > out.length ? (
              <p>
                The first {out.length} of {count}. Take passes back to see the
                others.
              </p>
            ) : null}
            <ul className="divide-y">
              {out.map((visit) => (
                <li className="space-y-2 py-4" key={visit.id}>
                  <h3 className="font-semibold break-words">
                    {visit.visitor}, {visit.company}
                  </h3>
                  <p className="flex items-center gap-1.5">
                    {late.has(visit.id) ? (
                      <TriangleAlert
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    ) : null}
                    {late.has(visit.id)
                      ? "Late, was valid until"
                      : "Valid until"}{" "}
                    {when(visit.valid_until)}
                  </p>
                  <p className="break-words">
                    Comes to see {visit.host}. Escort: {visit.escort}.
                  </p>
                  {can.has("passes.visitors.return") ? (
                    <KeptForm action={`${api}/${encodeURIComponent(visit.id)}`}>
                      <button className={LINK} type="submit">
                        The pass is back
                        <span className="sr-only">: {visit.visitor}</span>
                      </button>
                    </KeptForm>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
          {can.has("passes.visitors.issue") ? (
            <NewVisitor api={api} names={names} />
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
