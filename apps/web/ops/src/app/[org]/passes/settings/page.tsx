import type { PassLevelInput } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadSettings } from "@/lib/passes/data";
import { MOST_MONTHS } from "@/lib/passes/days";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Levels and conditions" };

function LevelForm({
  api,
  level,
}: Readonly<{ api: string; level: PassLevelInput | null }>) {
  return (
    <KeptForm action={api} className={CARD} comesBack>
      <input name="code" type="hidden" value={level?.code ?? ""} />
      <label className="block">
        Name
        <input
          className={FIELD}
          defaultValue={level?.label ?? ""}
          maxLength={100}
          name="label"
          required
        />
      </label>
      <label className="block">
        Longest time of a pass, in months
        <input
          className={FIELD}
          defaultValue={level?.max_months ?? ""}
          max={120}
          min={1}
          name="max_months"
          required
          type="number"
        />
      </label>
      {level ? (
        <>
          <input name="shown.label" type="hidden" value={level.label} />
          <input
            name="shown.max_months"
            type="hidden"
            value={level.max_months ?? MOST_MONTHS}
          />
          <input
            name="shown.enabled"
            type="hidden"
            value={level.enabled ? "on" : ""}
          />
        </>
      ) : null}
      {level ? (
        <label className="flex min-h-12 items-center gap-3 rounded-md border px-4 py-2">
          <input
            className="size-5 shrink-0"
            defaultChecked={level.enabled}
            name="enabled"
            type="checkbox"
          />
          People can choose this level
        </label>
      ) : null}
      <button className={BUTTON} type="submit">
        {level ? "Save the level" : "Add the level"}
      </button>
    </KeptForm>
  );
}

export default async function PassSettingsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/passes`;
  const api = `/api/org${base}`;
  return (
    <ReportFrame
      load={(token) => loadSettings(token, org)}
      org={org}
      part="Passes"
      path={`/${org}/passes/settings`}
      title="levels and conditions"
      what="Levels and conditions"
    >
      {({ can, conditions, levels }) => {
        const may = can.has("passes.levels.save");
        return (
          <>
            <a className={LINK} href={base}>
              Passes
            </a>
            <h1 className="text-2xl font-semibold">Levels and conditions</h1>
            <section aria-labelledby="levels" className="max-w-xl space-y-3">
              <h2 className="text-lg font-semibold" id="levels">
                Access levels
              </h2>
              <p>Passes that exist keep the name they were given.</p>
              <ul className="divide-y">
                {levels.map((level) => (
                  <li className="space-y-2 py-4" key={level.code}>
                    <h3 className="font-semibold break-words">{level.label}</h3>
                    <p>
                      At most {level.max_months ?? MOST_MONTHS} months
                      {level.enabled ? "" : ", not in use"}
                    </p>
                    {may ? (
                      <Fold title="Change it">
                        <LevelForm api={`${api}/levels`} level={level} />
                      </Fold>
                    ) : null}
                  </li>
                ))}
              </ul>
              {may ? (
                <Fold title="Add a level">
                  <LevelForm api={`${api}/levels`} level={null} />
                </Fold>
              ) : null}
            </section>
            <section
              aria-labelledby="conditions"
              className="max-w-xl space-y-3"
            >
              <h2 className="text-lg font-semibold" id="conditions">
                Conditions for a pass
              </h2>
              <p>
                {conditions
                  ? `Version ${conditions.version}, published ${when(conditions.published_at)}. A new text counts for applications from then on.`
                  : "There are no conditions yet. Nobody can apply before they are published."}
              </p>
              {may ? (
                <KeptForm action={`${api}/conditions`} comesBack>
                  <input
                    name="replaces"
                    type="hidden"
                    value={conditions?.version ?? ""}
                  />
                  <label className="block">
                    What the holder agrees to
                    <textarea
                      className={FIELD}
                      defaultValue={conditions?.text ?? ""}
                      maxLength={20_000}
                      name="text"
                      required
                      rows={10}
                    />
                  </label>
                  <button className={BUTTON} type="submit">
                    Publish the conditions
                  </button>
                </KeptForm>
              ) : (
                <p className="break-words whitespace-pre-wrap">
                  {conditions?.text}
                </p>
              )}
            </section>
          </>
        );
      }}
    </ReportFrame>
  );
}
