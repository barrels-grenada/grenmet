import type {
  KeyPublic,
  KeyStatus,
  PaginatedResponseKeyPublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeyState } from "@/components/fleet/key-state";
import {
  AnswerOffer,
  OfferKey,
  TakeBackOffer,
} from "@/components/fleet/key-steps";
import { FIELD, LINK, ReportFrame } from "@/components/report-frame";
import type { Colleagues, DeskFilter } from "@/lib/fleet/keys";
import { loadKeys } from "@/lib/fleet/keys";
import { KEY_WORDS } from "@/lib/fleet/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Keys" };

const LONGEST_SEARCH = 160;

/** What the list can show, as one choice. */
const SHOW: Record<string, { filter: DeskFilter; words: string }> = {
  all: { filter: {}, words: "All keys" },
  overdue: { filter: { overdue: true }, words: "Late" },
  left: { filter: { left: true }, words: "Holder has left" },
  ...Object.fromEntries(
    (["out", "in", "lost", "retired"] satisfies KeyStatus[]).map((status) => [
      status,
      { filter: { status }, words: KEY_WORDS[status] },
    ])
  ),
};
// The filter follows the status, which stays "in" for a key that a tenant has.
SHOW.in = {
  filter: { status: "in" },
  words: `${KEY_WORDS.in} or with a tenant`,
};

function Mine({
  api,
  can,
  item,
  others,
}: {
  api: string;
  can: ReadonlySet<string>;
  item: KeyPublic;
  others: Colleagues;
}) {
  const own = `${api}/${encodeURIComponent(item.id)}`;
  return (
    <li className="space-y-3 py-4">
      <h3 className="text-lg font-semibold break-words">{item.number}</h3>
      <KeyState item={item} />
      {item.note ? <p className="break-words">{item.note}</p> : null}
      {item.offered_to_me ? <AnswerOffer api={own} item={item} /> : null}
      {!item.offered_to_me && can.has("fleet.keys.hand_over") ? (
        <div className="flex flex-wrap items-start gap-3">
          {item.offered_to ? <TakeBackOffer api={own} item={item} /> : null}
          <OfferKey api={own} item={item} others={others} />
        </div>
      ) : null}
    </li>
  );
}

function Desk({
  base,
  desk,
  mayAdd,
  q,
  show,
}: {
  base: string;
  desk: PaginatedResponseKeyPublic;
  mayAdd: boolean;
  q: string;
  show: string;
}) {
  return (
    <section aria-labelledby="desk" className="space-y-4">
      <h2 className="text-lg font-semibold" id="desk">
        Key desk
      </h2>
      {mayAdd ? (
        <a className={LINK} href={`${base}/new`}>
          Add a key
        </a>
      ) : null}
      <form
        action={base}
        autoComplete="off"
        className="flex flex-wrap items-end gap-3"
      >
        <label className="block min-w-0 grow sm:max-w-xs">
          Number
          <input
            className={FIELD}
            defaultValue={q}
            maxLength={LONGEST_SEARCH}
            name="q"
            type="search"
          />
        </label>
        <label className="block">
          Show
          <select className={FIELD} defaultValue={show} name="show">
            {Object.entries(SHOW).map(([value, { words }]) => (
              <option key={value} value={value}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <button className={LINK} type="submit">
          Find
        </button>
      </form>
      <p>
        {desk.count === 0 ? "No key fits this." : `${desk.count} found.`}
        {desk.count > desk.data.length
          ? ` Only the first ${desk.data.length} are shown: search by number for the others.`
          : ""}
      </p>
      <ul className="divide-y">
        {desk.data.map((item) => (
          <li
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
            key={item.id}
          >
            <div className="min-w-0 space-y-1">
              <h3 className="text-lg font-semibold break-words">
                {item.number}
              </h3>
              {item.opens ? <p className="break-words">{item.opens}</p> : null}
              <KeyState item={item} />
            </div>
            <a className={LINK} href={`${base}/${encodeURIComponent(item.id)}`}>
              Open
              <span className="sr-only">: {item.number}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

const one = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : "";

export default async function KeysPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const q = one(asked.q).trim().slice(0, LONGEST_SEARCH);
  const show = Object.hasOwn(SHOW, one(asked.show)) ? one(asked.show) : "all";
  const filter = { ...SHOW[show]?.filter, ...(q ? { q } : {}) };
  const base = `/${encodeURIComponent(org)}/keys`;
  return (
    <ReportFrame
      load={(token) => loadKeys(token, org, filter)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/keys`}
      title="keys"
      what="The keys"
    >
      {({ can, desk, mine, others }) => {
        const parts = [
          {
            keys: mine.filter((item) => item.offered_to_me),
            title: "Offered to you",
          },
          {
            keys: mine.filter((item) => !item.offered_to_me),
            title: "Keys you have",
          },
        ];
        return (
          <>
            <h1 className="text-2xl font-semibold">Keys</h1>
            {mine.length === 0 ? <p>You have no key at the moment.</p> : null}
            {parts.map(({ keys, title }) =>
              keys.length === 0 ? null : (
                <section aria-label={title} key={title}>
                  <h2 className="text-lg font-semibold">{title}</h2>
                  <ul className="divide-y">
                    {keys.map((item) => (
                      <Mine
                        api={`/api/org${base}`}
                        can={can}
                        item={item}
                        key={item.id}
                        others={others}
                      />
                    ))}
                  </ul>
                </section>
              )
            )}
            {mine.length > 0 && !can.has("fleet.keys.hand_over") ? (
              <p>Give a key back at the keys office when you are done.</p>
            ) : null}
            {desk ? (
              <Desk
                base={base}
                desk={desk}
                mayAdd={can.has("fleet.keys.write")}
                q={q}
                show={show}
              />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
