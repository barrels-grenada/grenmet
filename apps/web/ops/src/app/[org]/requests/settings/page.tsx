import type { RequestKind, RequestSettingsPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadSettings } from "@/lib/requests/settings";
import {
  MAX_DAYS,
  MIN_DAYS,
  settingsPrint,
  tickOf,
} from "@/lib/requests/settings-inputs";
import { KINDS } from "@/lib/requests/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Request settings" };

/** For a plain post, whose notice carries no sentence of its own. */
const WORDS = {
  "request-settings": {
    conflict:
      "Nothing was saved. Review the current settings. To open Camera footage, check that an active staff member has both permissions shown beside the form.",
    failed:
      "Nothing was saved. If you opened a form, also tick that somebody reads its requests. If not, try again.",
  },
};

function Tick({
  checked = false,
  children,
  hint,
  name,
  noDraft = false,
}: {
  checked?: boolean;
  children: React.ReactNode;
  hint?: string;
  name: string;
  noDraft?: boolean;
}) {
  return (
    <div>
      <label className="flex min-h-12 items-center gap-3">
        <input
          aria-describedby={hint ? `${name}-hint` : undefined}
          className="size-5 shrink-0"
          data-no-draft={noDraft ? "" : undefined}
          defaultChecked={checked}
          name={name}
          type="checkbox"
          value="1"
        />
        {children}
      </label>
      {hint ? (
        <p className="text-muted-foreground ms-8 text-sm" id={`${name}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function Names({
  hint,
  label,
  name,
  values,
}: {
  hint: string;
  label: string;
  name: string;
  values: string[];
}) {
  return (
    <label className="block">
      {label} (optional)
      <span className="text-muted-foreground block text-sm">{hint}</span>
      <textarea
        className={FIELD}
        defaultValue={values.join("\n")}
        name={name}
        rows={4}
      />
    </label>
  );
}

function SettingsForm({
  api,
  settings,
}: {
  api: string;
  settings: RequestSettingsPublic;
}) {
  return (
    <KeptForm action={api} className="max-w-2xl space-y-6" comesBack>
      <input name="seen" type="hidden" value={settingsPrint(settings)} />
      <fieldset>
        <legend className="text-lg font-semibold">
          Forms open on the website
        </legend>
        <p className="text-muted-foreground">
          A ticked form takes requests from the public as soon as you save.
          Closing one keeps the requests that came in.
        </p>
        {(Object.keys(KINDS) as RequestKind[]).map((kind) => (
          <Tick
            checked={settings.open_kinds.includes(kind)}
            hint={
              kind === "footage"
                ? "To open this form, give an active staff member access to both the requests inbox and camera footage requests. Make sure someone with that access can also make decisions."
                : undefined
            }
            key={kind}
            name={tickOf(kind)}
          >
            {KINDS[kind]}
          </Tick>
        ))}
      </fieldset>
      <Tick name="staffed" noDraft>
        Somebody reads the requests of these forms every working day. Needed to
        open a form.
      </Tick>
      <Names
        hint="One on each line. With a list here, every form asks for the airport."
        label="Airports"
        name="airports"
        values={settings.airports}
      />
      <Names
        hint="One on each line. A request can be given to one of them."
        label="Teams"
        name="teams"
        values={settings.teams}
      />
      <label className="block">
        Days until contact details and answers are removed
        <span className="text-muted-foreground block text-sm">
          Counted from the day a request is closed, {MIN_DAYS} to {MAX_DAYS}.
          The forms tell the sender. A shorter time also applies to the requests
          that are here already. We remove camera footage request details{" "}
          {MIN_DAYS} days after receipt.
        </span>
        <input
          className={FIELD}
          defaultValue={settings.retention_days}
          inputMode="numeric"
          max={MAX_DAYS}
          min={MIN_DAYS}
          name="retention_days"
          required
          type="number"
        />
      </label>
      <button className={BUTTON} type="submit">
        Save the settings
      </button>
    </KeptForm>
  );
}

function ReadOnly({ settings }: { settings: RequestSettingsPublic }) {
  const { airports, open_kinds, retention_days, teams } = settings;
  const open = open_kinds.map((kind) => KINDS[kind]).join(", ");
  return (
    <div className="space-y-2">
      <p>{open ? `Open on the website: ${open}.` : "No form is open."}</p>
      <p>Airports: {airports.join(", ") || "none listed"}.</p>
      <p className="wrap-anywhere">
        Teams: {teams.join(", ") || "none listed"}.
      </p>
      <p>
        Contact details and answers are removed {retention_days} days after a
        request is closed. We remove camera footage request details {MIN_DAYS}{" "}
        days after receipt.
      </p>
      <p className="text-muted-foreground">
        Your role can read these settings, not change them.
      </p>
    </div>
  );
}

export default async function RequestSettingsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  return (
    <ReportFrame
      load={(token) => loadSettings(token, org)}
      org={org}
      part="public requests"
      path={`/${org}/requests/settings`}
      title="request settings"
      what="The settings of the requests"
      words={WORDS}
    >
      {(settings) => (
        <>
          <a className={LINK} href={`/${encodeURIComponent(org)}/requests`}>
            All requests
          </a>
          <h1 className="text-2xl font-semibold">Request settings</h1>
          {settings.can_change ? (
            <SettingsForm
              api={`/api/org/${encodeURIComponent(org)}/requests/settings`}
              settings={settings}
            />
          ) : (
            <ReadOnly settings={settings} />
          )}
        </>
      )}
    </ReportFrame>
  );
}
