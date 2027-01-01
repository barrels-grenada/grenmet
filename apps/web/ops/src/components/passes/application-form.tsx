import type { AccessPassPublic, PassAction } from "@barrelsgd/api-client";
import { BUTTON, FIELD } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import type { ApplyData } from "@/lib/passes/data";
import { ACTION_WORDS } from "@/lib/passes/words";
import { when } from "@/lib/report-format";

interface Filled {
  from: string;
  value: string;
}

const EMPTY: Filled = { from: "", value: "" };

/** Each field from the best source there is, with the words that name it. */
function fill(
  { about, me, own }: ApplyData,
  organisationName: string
): Record<"company" | "name" | "phone", Filled> {
  // The API lists the newest first.
  const last = about ?? own[0];
  const from = last
    ? `From your application of ${when(last.created_at)}.`
    : "From your account.";
  if (last) {
    return {
      company: { from, value: last.company },
      name: { from, value: last.applicant_name },
      phone: { from, value: last.phone },
    };
  }
  return {
    company: {
      from: "From this organisation. Change it if you work for another company.",
      value: organisationName,
    },
    name: me.name ? { from, value: me.name } : EMPTY,
    phone: me.phone ? { from, value: me.phone } : EMPTY,
  };
}

function Text({
  autoComplete,
  filled: { from, value },
  label,
  max,
  missing,
  name,
  type = "text",
}: Readonly<{
  autoComplete: string;
  filled: Filled;
  label: string;
  max: number;
  missing: string;
  name: string;
  type?: "tel" | "text";
}>) {
  return (
    <label className="block">
      {label}
      <input
        autoComplete={autoComplete}
        className={FIELD}
        defaultValue={value}
        maxLength={max}
        name={name}
        required
        type={type}
      />
      <span className="text-muted-foreground">{from || missing}</span>
    </label>
  );
}

function Level({
  about,
  levels,
}: Readonly<{
  about: AccessPassPublic | null;
  levels: ApplyData["levels"];
}>) {
  const open = levels.filter((level) => level.enabled);
  const same = open.some((level) => level.code === about?.level_code);
  return (
    <label className="block">
      Where you need to go
      <select
        className={FIELD}
        defaultValue={same ? about?.level_code : ""}
        name="level_code"
        required
      >
        <option value="">Choose…</option>
        {open.map(({ code, label }) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </select>
      {about ? (
        <span className="text-muted-foreground">
          {same
            ? "As on that application."
            : `"${about.level}" is no longer in use. Choose another one.`}
        </span>
      ) : null}
    </label>
  );
}

/** The choice is made in the form, so an open choice says when the note is needed. */
function noteNeed(action: PassAction | null): string {
  if (action === "other") return "";
  return action
    ? "(optional)"
    : `(optional, but needed for "${ACTION_WORDS.other}")`;
}

function What({ action }: Readonly<{ action: PassAction | null }>) {
  if (action) {
    return (
      <>
        <p>
          What you ask for: <strong>{ACTION_WORDS[action]}</strong>
        </p>
        <input name="action" type="hidden" value={action} />
      </>
    );
  }
  return (
    <label className="block">
      What you need
      <select className={FIELD} defaultValue="" name="action" required>
        <option value="">Choose…</option>
        <option value="new">{ACTION_WORDS.new}</option>
        <option value="other">{ACTION_WORDS.other}, see my note</option>
      </select>
    </label>
  );
}

/** For a new application, one about an earlier pass, and a corrected one. */
export function ApplicationForm({
  action,
  api,
  button,
  data,
  organisationName,
  previous,
  version,
}: Readonly<{
  /** Fixed for a form about an earlier pass; null lets the person choose. */
  action: PassAction | null;
  api: string;
  button: string;
  data: ApplyData;
  organisationName: string;
  previous: string | null;
  version?: number;
}>) {
  const { about, conditions, levels } = data;
  if (!conditions) {
    return (
      <p>
        Nobody can apply yet: the security manager has not published the
        conditions for a pass.
      </p>
    );
  }
  const filled = fill(data, organisationName);
  // Only a correction is about the same application, so only it keeps the note.
  const note = previous === about?.id ? "" : (about?.note ?? "");
  return (
    <KeptForm
      action={api}
      className="max-w-xl space-y-4"
      comesBack
      once={version === undefined ? crypto.randomUUID() : undefined}
    >
      <p>
        We filled in what the system knows. Look it over before you send it.
      </p>
      <What action={action} />
      {version === undefined ? null : (
        <input name="version" type="hidden" value={version} />
      )}
      <input name="previous_id" type="hidden" value={previous ?? ""} />
      <Text
        autoComplete="name"
        filled={filled.name}
        label="Your name, as on your identity card"
        max={160}
        missing="Your account shows no name."
        name="applicant_name"
      />
      <Text
        autoComplete="organization"
        filled={filled.company}
        label="Company"
        max={160}
        missing=""
        name="company"
      />
      <Text
        autoComplete="tel"
        filled={filled.phone}
        label="Phone"
        max={30}
        missing="Your account has no phone number."
        name="phone"
        type="tel"
      />
      <Level about={about} levels={levels} />
      <label className="block">
        Note {noteNeed(action)}
        <textarea
          className={FIELD}
          defaultValue={note}
          maxLength={500}
          name="note"
          rows={3}
        />
        <span className="text-muted-foreground">
          For example what changed, or why you need to go there.
        </span>
      </label>
      <section aria-labelledby="conditions" className="space-y-2">
        <h2 className="text-lg font-semibold" id="conditions">
          Conditions
        </h2>
        <p className="bg-card rounded-md border p-4 break-words whitespace-pre-wrap">
          {conditions.text}
        </p>
        <p className="text-muted-foreground">
          Published {when(conditions.published_at)}.
        </p>
      </section>
      <input
        name="conditions_version"
        type="hidden"
        value={conditions.version}
      />
      <label className="flex min-h-12 items-center gap-3 rounded-md border px-4 py-2">
        <input
          className="size-5 shrink-0"
          data-no-draft=""
          name="agreed"
          required
          type="checkbox"
        />
        I read the conditions and agree to them
      </label>
      <button className={BUTTON} type="submit">
        {button}
      </button>
    </KeptForm>
  );
}
