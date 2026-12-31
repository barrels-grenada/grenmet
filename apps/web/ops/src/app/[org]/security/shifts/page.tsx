import type { Metadata } from "next";
import { Pager } from "@/components/guarding/pager";
import { LINK, ReportFrame } from "@/components/report-frame";
import { airportFrom, loadShifts, pageFrom } from "@/lib/guarding/data";
import { nameOf } from "@/lib/guarding/words";
import { airportName, when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Security shifts" };

export default async function ShiftsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ airport?: string; page?: string }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const page = pageFrom(asked.page);
  const base = `/${encodeURIComponent(org)}/security`;
  return (
    <ReportFrame
      load={(token) => loadShifts(token, org, airportFrom(asked.airport), page)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/shifts`}
      title="security shifts"
      what="Security shifts"
    >
      {({ airport, shifts }) => (
        <>
          <a
            className={LINK}
            href={airport ? `${base}?airport=${airport}` : base}
          >
            Security
          </a>
          <h1 className="text-2xl font-semibold">Shifts</h1>
          {airport ? <p>{airportName(airport)}</p> : null}
          {shifts?.data.length ? null : <p>No shift is on this page.</p>}
          <ul className="divide-y">
            {shifts?.data.map((shift) => (
              <li className="space-y-2 py-4" key={shift.id}>
                <h2 className="font-semibold">
                  <a
                    className="inline-flex min-h-12 items-center underline underline-offset-2"
                    href={`${base}/shifts/${encodeURIComponent(shift.id)}`}
                  >
                    {when(shift.started_at)}
                    {shift.handed_over_at
                      ? ` to ${when(shift.handed_over_at)}`
                      : ", running"}
                  </a>
                </h2>
                <p className="break-words">
                  Started by {nameOf(shift.started_by)}.
                  {shift.handed_over_at
                    ? ` Handed over by ${nameOf(shift.handed_over_by)}, ${
                        shift.accepted_at
                          ? `accepted by ${nameOf(shift.accepted_by)}`
                          : "not accepted yet"
                      }.`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
          <Pager
            count={shifts?.count ?? 0}
            href={`${base}/shifts?airport=${airport ?? ""}`}
            page={page}
          />
        </>
      )}
    </ReportFrame>
  );
}
