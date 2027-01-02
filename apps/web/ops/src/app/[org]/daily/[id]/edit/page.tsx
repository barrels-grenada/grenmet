import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { OWN_FIELDS, ReportParts } from "@/components/report-content";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { airportName, longDay, when } from "@/lib/report-format";
import { loadDraft, REPORT_CONFLICTS } from "@/lib/reports";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Complete the daily report" };

export default async function EditDailyReportPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const base = `/${encodeURIComponent(org)}`;
  const page = `${base}/daily/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadDraft(token, org, id)}
      org={org}
      path={`/${org}/daily/${id}/edit`}
      title="daily report"
      what="Daily reports to complete"
      words={{
        "report-save": {
          conflict: REPORT_CONFLICTS.report,
          partial:
            "Your text is saved, but the report may not be sent. Look below which version is sent. A new version needs a reason.",
        },
      }}
    >
      {(draft) => (
        <div className="max-w-3xl space-y-6">
          <header className="space-y-2">
            <h1 className="text-2xl font-semibold">{longDay(draft.day)}</h1>
            {draft.airport ? <p>{airportName(draft.airport)}</p> : null}
            <p className="text-muted-foreground">
              Last saved {when(draft.updated_at)}
              {draft.updated_by_name ? ` by ${draft.updated_by_name}` : ""}.
              {draft.latest
                ? ` Version ${draft.latest.number} is sent and stays as it is until you send again.`
                : " Not sent yet."}
            </p>
            <a className={LINK} href={page}>
              {draft.latest ? "Read the sent version" : "Back"}
            </a>
          </header>
          {draft.cannot_send ? (
            <p className="border-destructive rounded-md border px-4 py-3">
              You can save, but not send. {draft.cannot_send}
            </p>
          ) : null}
          <KeptForm
            action={`/api/org${page}/save`}
            className="bg-card space-y-5 rounded-md border p-4"
            comesBack
            keep="reason"
          >
            <h2 className="text-lg font-semibold">What only you can tell</h2>
            <p className="text-muted-foreground">
              Leave a field empty and the report says &ldquo;Not
              reported&rdquo;. If there is nothing to tell, write so.
            </p>
            <input name="revision" type="hidden" value={draft.revision} />
            <input name="seen_key" type="hidden" value={draft.seen_key} />
            {OWN_FIELDS.map(({ hint, name, title }) => (
              <div key={name}>
                <label className="font-medium" htmlFor={name}>
                  {title}
                </label>
                <p
                  className="text-muted-foreground text-sm"
                  id={`${name}-hint`}
                >
                  {hint}
                </p>
                <textarea
                  aria-describedby={`${name}-hint`}
                  className={FIELD}
                  defaultValue={draft.content.own[name] ?? ""}
                  id={name}
                  maxLength={2000}
                  name={name}
                  rows={3}
                />
              </div>
            ))}
            {draft.latest && !draft.cannot_send ? (
              <label className="block font-medium">
                Why does the report change?
                <input
                  className={FIELD}
                  maxLength={500}
                  name="reason"
                  required
                />
              </label>
            ) : null}
            {draft.content.whole_day ? null : (
              <p>
                The day is not over. If you send now, the report says it covers
                the day until this moment.
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              {draft.cannot_send ? null : (
                <button
                  className={BUTTON}
                  name="intent"
                  type="submit"
                  value="send"
                >
                  {draft.latest ? "Send a new version" : "Send the report"}
                </button>
              )}
              <button
                className={LINK}
                formNoValidate
                name="intent"
                type="submit"
                value="save"
              >
                Save, send later
              </button>
            </div>
          </KeptForm>
          <p className="text-muted-foreground">
            Below is what the system puts in the report. Is something wrong or
            missing? Save what you typed, correct it in the log or the list,
            then read this page again. Private entries are never in the report.
          </p>
          <ReportParts base={base} content={draft.content} />
        </div>
      )}
    </ReportFrame>
  );
}
