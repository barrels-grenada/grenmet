import type {
  AccessPassPage,
  AccessPassPublic,
  PassAction,
  PassSearch,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { Ask } from "@/components/passes/ask";
import { PassState } from "@/components/passes/pass-state";
import { FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { Pages, pageNumber } from "@/components/tickets/parts";
import { grenadaToday } from "@/lib/log-day";
import { loadPasses } from "@/lib/passes/data";
import { ACTION_WORDS, stateOf } from "@/lib/passes/words";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Passes" };

const SOON_DAYS = 30;

/** What the team's list can show, as one choice. */
const SHOW: Record<string, { filter: PassSearch; words: string }> = {
  waiting: { filter: { waiting: true }, words: "Waiting for you" },
  collect: { filter: { to_collect: true }, words: "Cards to collect" },
  ending: {
    filter: { expiring_days: SOON_DAYS },
    words: `Ending within ${SOON_DAYS} days`,
  },
  submitted: { filter: { status: "submitted" }, words: "To decide" },
  approved: { filter: { status: "approved" }, words: "To issue" },
  issued: { filter: { status: "issued" }, words: "Issued" },
  all: { filter: {}, words: "All" },
};

/** What a person can ask for about a pass they had, from where it is now. */
function asks(pass: AccessPassPublic): PassAction[] {
  switch (stateOf(pass)) {
    case "issued":
      return ["renewal", "replacement", "change_details"];
    case "expired":
      return ["renewal"];
    case "lost":
      return ["replacement"];
    case "returned":
      // A card handed in before its last day is replaced, not renewed.
      return pass.valid_to && pass.valid_to < grenadaToday()
        ? ["renewal"]
        : ["replacement"];
    default:
      return [];
  }
}

const ASK_WORDS: Partial<Record<PassAction, string>> = {
  change_details: "Change the details",
  renewal: "Renew it",
  replacement: "Ask for a new card",
};

/** The rights that open another page from here. */
const MORE = [
  "passes.applications.submit",
  "passes.levels.save",
  "passes.visitors.read",
];

function Own({
  base,
  may,
  own,
}: {
  base: string;
  may: ReadonlySet<string>;
  own: AccessPassPublic[];
}) {
  // A pass with a later application about it is dealt with there.
  const followed = new Set(
    own
      .filter(
        ({ cancelled_before_use_at, status }) =>
          !cancelled_before_use_at && status !== "refused"
      )
      .map(({ previous_id }) => previous_id)
  );
  return (
    <section aria-labelledby="own" className="space-y-4">
      <h2 className="text-lg font-semibold" id="own">
        Your passes
      </h2>
      {own.length === 0 ? <p>You have not applied for a pass yet.</p> : null}
      <ul className="divide-y">
        {own.map((pass) => {
          const id = encodeURIComponent(pass.id);
          return (
            <li className="space-y-3 py-4" key={pass.id}>
              <PassState pass={pass} />
              <p className="text-muted-foreground">
                {ACTION_WORDS[pass.action]}, applied {when(pass.created_at)}
              </p>
              {pass.status === "changes_requested" ? (
                <a className={LINK} href={`${base}/${id}/correct`}>
                  Correct it and send it again
                </a>
              ) : null}
              {followed.has(pass.id) ||
              !may.has("passes.applications.submit") ? null : (
                <div className="flex flex-wrap gap-3">
                  {asks(pass).map((action) => (
                    <a
                      className={LINK}
                      href={`${base}/apply?about=${id}&for=${action}`}
                      key={action}
                    >
                      {ASK_WORDS[action]}
                    </a>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Team({
  base,
  show,
  team,
}: {
  base: string;
  show: string;
  team: AccessPassPage;
}) {
  return (
    <section aria-labelledby="team" className="space-y-4">
      <h2 className="text-lg font-semibold" id="team">
        {SHOW[show]?.words}
      </h2>
      <form
        action={base}
        autoComplete="off"
        className="flex flex-wrap items-end gap-3"
      >
        <label className="block">
          Show
          <select className={FIELD} defaultValue={show} name="show">
            {Object.entries(SHOW).map(([key, { words }]) => (
              <option key={key} value={key}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <button className={LINK} type="submit">
          Show
        </button>
      </form>
      {team.data.length === 0 ? <p>Nothing here.</p> : null}
      {show !== "collect" && team.count > team.data.length ? (
        <p>
          The newest {team.data.length} of {team.count}. Search for a name to
          find another one.
        </p>
      ) : null}
      <ul className="divide-y">
        {team.data.map((pass) => (
          <li className="space-y-2 py-4" key={pass.id}>
            <a
              className="inline-flex min-h-12 max-w-full min-w-0 items-center text-lg font-semibold underline underline-offset-2"
              href={`${base}/${encodeURIComponent(pass.id)}`}
            >
              {pass.holder_deleted
                ? `Card ${pass.number}`
                : `${pass.applicant_name}, ${pass.company}`}
            </a>
            <PassState pass={pass} />
            {pass.holder_deleted ? null : (
              <p className="text-muted-foreground">
                {ACTION_WORDS[pass.action]}, applied {when(pass.created_at)}
              </p>
            )}
          </li>
        ))}
      </ul>
      {show === "collect" ? (
        <Pages
          address={(next) => `${base}?show=collect&page=${next}`}
          count={team.count}
          page={team.page}
          size={team.size}
        />
      ) : null}
    </section>
  );
}

export default async function PassesPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ page?: string | string[]; show?: string | string[] }>;
}) {
  const { org } = await params;
  const query = await searchParams;
  const asked = query.show;
  const show =
    typeof asked === "string" && Object.hasOwn(SHOW, asked) ? asked : "waiting";
  const filter = SHOW[show]?.filter ?? {};
  const base = `/${encodeURIComponent(org)}/passes`;
  const api = `/api/org${base}`;
  return (
    <ReportFrame
      load={(token) =>
        show === "collect"
          ? loadPasses(token, org, filter, pageNumber(query.page))
          : loadPasses(token, org, filter)
      }
      org={org}
      part="Passes"
      path={`/${org}/passes`}
      title="passes"
      what="Passes"
    >
      {({ can, own, team }) => (
        <>
          <h1 className="text-2xl font-semibold">Passes</h1>
          {can.has("passes.cards.check") ? (
            <Ask
              action={`${api}/check`}
              base={base}
              button="Check it"
              hint="Shows only whether the pass is valid now, never who has it."
              label="Number on a card"
              name="number"
            />
          ) : null}
          {MORE.some((right) => can.has(right)) ? (
            <div className="flex flex-wrap gap-3">
              {can.has("passes.applications.submit") ? (
                <a className={LINK} href={`${base}/apply`}>
                  Apply for a pass
                </a>
              ) : null}
              {can.has("passes.visitors.read") ? (
                <a className={LINK} href={`${base}/visitors`}>
                  Visitors
                </a>
              ) : null}
              {can.has("passes.levels.save") ? (
                <a className={LINK} href={`${base}/settings`}>
                  Levels and conditions
                </a>
              ) : null}
            </div>
          ) : null}
          {team ? (
            <>
              <Team base={base} show={show} team={team} />
              <Ask
                action={`${api}/find`}
                base={base}
                button="Find"
                hint="The newest ones come first."
                label="Name, company or number"
                name="q"
              />
            </>
          ) : null}
          {own ? <Own base={base} may={can} own={own} /> : null}
        </>
      )}
    </ReportFrame>
  );
}
