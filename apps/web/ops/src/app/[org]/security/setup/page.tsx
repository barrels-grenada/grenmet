import type {
  GuardPatrolPublic,
  GuardPostPublic,
  GuardStaffAirports,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadSetup } from "@/lib/guarding/data";
import { count, nameOf } from "@/lib/guarding/words";
import { AIRPORT_CODES, airportName } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Posts and patrols" };

function AirportField({ codes }: Readonly<{ codes: string[] }>) {
  return (
    <label className="block">
      Airport
      <select className={FIELD} defaultValue="" name="airport" required>
        <option value="">Choose…</option>
        {codes.map((code) => (
          <option key={code} value={code}>
            {airportName(code)}
          </option>
        ))}
      </select>
    </label>
  );
}

function NameField({ given }: Readonly<{ given?: string }>) {
  return (
    <label className="block">
      Name
      <input
        autoComplete="off"
        className={FIELD}
        defaultValue={given}
        maxLength={80}
        name="name"
        required
      />
    </label>
  );
}

function PatrolFields({ patrol }: Readonly<{ patrol?: GuardPatrolPublic }>) {
  return (
    <>
      <NameField given={patrol?.name} />
      <label className="block">
        Points, one on each line, in walking order
        <textarea
          className={FIELD}
          defaultValue={patrol?.points.join("\n")}
          name="points"
          required
          rows={6}
        />
      </label>
      <label className="block">
        Rounds in each shift (if there is a number)
        <input
          className={FIELD}
          defaultValue={patrol?.per_shift ?? ""}
          inputMode="numeric"
          max={50}
          min={1}
          name="per_shift"
          type="number"
        />
      </label>
    </>
  );
}

/** What every change of a row sends: what the page showed, and whether it is in use. */
function RowFields({
  row,
}: Readonly<{ row: GuardPatrolPublic | GuardPostPublic }>) {
  return (
    <>
      <input name="revision" type="hidden" value={row.revision} />
      <label className="flex min-h-12 items-center gap-3">
        <input
          className="size-5 shrink-0"
          defaultChecked={row.archived_at !== null}
          name="archived"
          type="checkbox"
        />
        Out of use. What happened there stays on the record.
      </label>
    </>
  );
}

const Save = () => (
  <button className={BUTTON} type="submit">
    Save
  </button>
);

/** One person and the airports whose board they see. */
function Staff({
  action,
  codes,
  manage,
  person,
}: Readonly<{
  action: string;
  codes: string[];
  manage: boolean;
  person: GuardStaffAirports;
}>) {
  const name = nameOf(person);
  const places = person.airports.map(airportName).join(", ");
  return (
    <li className="space-y-2 py-4">
      <p className="break-words">
        <span className="font-semibold">{name}</span>,{" "}
        {person.everywhere
          ? "every airport (security manager)"
          : places || "no airport chosen, sees no board"}
      </p>
      {manage && !person.everywhere ? (
        <Fold title={`Choose the airport of ${name}`}>
          <KeptForm action={action} className={CARD} comesBack>
            <input
              name="shown"
              type="hidden"
              value={person.airports.join(",")}
            />
            <fieldset>
              <legend>Works at</legend>
              {codes.map((code) => (
                <label className="flex min-h-12 items-center gap-3" key={code}>
                  <input
                    className="size-5 shrink-0"
                    defaultChecked={person.airports.includes(code)}
                    name={`at_${code}`}
                    type="checkbox"
                  />
                  {airportName(code)}
                </label>
              ))}
            </fieldset>
            <p className="text-muted-foreground">
              They leave a post at an airport you take away.
            </p>
            <Save />
          </KeptForm>
        </Fold>
      ) : null}
    </li>
  );
}

export default async function SetupPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/security`;
  const api = `/api/org${base}`;
  return (
    <ReportFrame
      load={(token) => loadSetup(token, org)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/setup`}
      title="posts and patrols"
      what="The list of posts and patrols"
    >
      {({ can, patrols, posts, staff }) => {
        const manage = can.has("guarding.setup.manage");
        const codes = [
          ...new Set([
            ...AIRPORT_CODES,
            ...[...posts, ...patrols].map(({ airport }) => airport),
            ...staff.flatMap(({ airports }) => airports),
          ]),
        ];
        return (
          <>
            <a className={LINK} href={base}>
              Security
            </a>
            <h1 className="text-2xl font-semibold">Posts and patrols</h1>
            <div className="max-w-xl space-y-2">
              <p>
                Write short names that your guards know. Do not write how a
                place is guarded, codes, or where it is weak.
              </p>
              <p>
                Officers and supervisors see only the airports you choose for
                them below. Security managers see every airport.
              </p>
            </div>
            <section aria-labelledby="staff" className="space-y-3">
              <h2 className="text-lg font-semibold" id="staff">
                Who works where
              </h2>
              {staff.length === 0 ? (
                <p>Nobody has a Security role yet.</p>
              ) : null}
              <ul className="divide-y">
                {staff.map((person) => (
                  <Staff
                    action={`${api}/staff/${encodeURIComponent(person.user_id)}/airports`}
                    codes={codes}
                    key={person.user_id}
                    manage={manage}
                    person={person}
                  />
                ))}
              </ul>
            </section>
            <section aria-labelledby="posts" className="space-y-3">
              <h2 className="text-lg font-semibold" id="posts">
                Posts
              </h2>
              {posts.length === 0 ? <p>No posts yet.</p> : null}
              <ul className="divide-y">
                {posts.map((post) => (
                  <li className="space-y-2 py-4" key={post.id}>
                    <p className="break-words">
                      <span className="font-semibold">{post.name}</span>,{" "}
                      {airportName(post.airport)}
                      {post.archived_at ? ", out of use" : ""}
                    </p>
                    {manage ? (
                      <Fold title={`Change ${post.name}`}>
                        <KeptForm
                          action={`${api}/posts/${encodeURIComponent(post.id)}/edit`}
                          className={CARD}
                          comesBack
                        >
                          <NameField given={post.name} />
                          <RowFields row={post} />
                          <Save />
                        </KeptForm>
                      </Fold>
                    ) : null}
                  </li>
                ))}
              </ul>
              {manage ? (
                <Fold title="Add a post">
                  <KeptForm
                    action={`${api}/register/post`}
                    className={CARD}
                    comesBack
                  >
                    <AirportField codes={codes} />
                    <NameField />
                    <Save />
                  </KeptForm>
                </Fold>
              ) : null}
            </section>
            <section aria-labelledby="patrols" className="space-y-3">
              <h2 className="text-lg font-semibold" id="patrols">
                Patrols
              </h2>
              {patrols.length === 0 ? <p>No patrols yet.</p> : null}
              <ul className="divide-y">
                {patrols.map((patrol) => (
                  <li className="space-y-2 py-4" key={patrol.id}>
                    <p className="break-words">
                      <span className="font-semibold">{patrol.name}</span>,{" "}
                      {airportName(patrol.airport)},{" "}
                      {count(patrol.points.length, "point")}
                      {patrol.archived_at ? ", out of use" : ""}
                    </p>
                    {manage ? (
                      <Fold title={`Change ${patrol.name}`}>
                        <KeptForm
                          action={`${api}/patrols/${encodeURIComponent(patrol.id)}/edit`}
                          className={CARD}
                          comesBack
                        >
                          <PatrolFields patrol={patrol} />
                          <RowFields row={patrol} />
                          <Save />
                        </KeptForm>
                      </Fold>
                    ) : null}
                  </li>
                ))}
              </ul>
              {manage ? (
                <Fold title="Add a patrol">
                  <KeptForm
                    action={`${api}/register/patrol`}
                    className={CARD}
                    comesBack
                  >
                    <AirportField codes={codes} />
                    <PatrolFields />
                    <Save />
                  </KeptForm>
                </Fold>
              ) : null}
            </section>
          </>
        );
      }}
    </ReportFrame>
  );
}
