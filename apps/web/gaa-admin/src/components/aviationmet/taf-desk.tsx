"use client";

import type { TafPublic } from "@barrelsgd/api-client";
import {
  aviationmetGetMyAccessQueryKey,
  aviationmetListTafsQueryKey,
  aviationmetNextTafWindowQueryKey,
  useAuthGetUserMe,
  useAviationmetGetMyAccess,
  useAviationmetGetTaf,
  useAviationmetListTafs,
  useAviationmetNextTafWindow,
  useOrganisationsListMine,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useEffect, useState } from "react";
import type { TafAccess, TafPlaces, TafSection } from "@/lib/aviationmet/taf";
import {
  placesIn,
  sectionOf,
  statusLabel,
  tafAccess,
} from "@/lib/aviationmet/taf";
import { errorStatus, formatDesk } from "@/lib/aviationmet/warnings";
import { organisationKey } from "@/lib/organisation-key";
import { startOrganisation } from "@/lib/start-organisation";
import { TafPanel } from "./taf-detail";
import { TafForm } from "./taf-form";

const TICK_MS = 30_000;
const PAGE_SIZE = 50;
/** A TAF comes into force and ends by the clock, and other people issue TAFs too. */
const READ_AGAIN = {
  refetchInterval: TICK_MS,
  refetchOnWindowFocus: "always",
  retry: false,
} as const;

type ListQuery = NonNullable<
  Parameters<typeof aviationmetListTafsQueryKey>[0]
>["query"];

function useTafList(organisationId: string, query: ListQuery) {
  return useAviationmetListTafs(
    { headers: { "X-Barrels-Organisation": organisationId }, query },
    {
      query: {
        ...READ_AGAIN,
        queryKey: organisationKey(
          aviationmetListTafsQueryKey({ query }),
          organisationId
        ),
      },
    }
  );
}

function useNextWindow(organisationId: string) {
  return useAviationmetNextTafWindow(
    { headers: { "X-Barrels-Organisation": organisationId } },
    {
      query: {
        ...READ_AGAIN,
        queryKey: organisationKey(
          aviationmetNextTafWindowQueryKey(),
          organisationId
        ),
      },
    }
  );
}

function Row({
  now,
  onOpen,
  places,
  taf,
}: {
  now: Date;
  onOpen: () => void;
  places: TafPlaces;
  taf: TafPublic;
}) {
  return (
    <li className="border-b py-2 last:border-b-0">
      <button
        className="w-full text-left text-sm"
        onClick={onOpen}
        type="button"
      >
        <span className="font-medium">
          {taf.message_type} {taf.aerodrome}
        </span>{" "}
        <span>{statusLabel(taf, now, places?.get(taf.id))}</span>
        <span className="text-muted-foreground block text-xs">
          {formatDesk(taf.valid_from)} to {formatDesk(taf.valid_to)}
        </span>
      </button>
    </li>
  );
}

function Section({
  empty,
  more,
  now,
  onOpen,
  places,
  tafs,
  title,
}: {
  empty: string;
  more: boolean;
  now: Date;
  onOpen: (id: string) => void;
  places: TafPlaces;
  tafs: TafPublic[];
  title: string;
}) {
  return (
    <section aria-label={title}>
      <h2 className="text-sm font-medium">{title}</h2>
      {tafs.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <ul>
          {tafs.map((taf) => (
            <Row
              key={taf.id}
              now={now}
              onOpen={() => onOpen(taf.id)}
              places={places}
              taf={taf}
            />
          ))}
        </ul>
      )}
      {more ? (
        <p className="text-muted-foreground text-xs">
          More TAFs exist than are shown here.
        </p>
      ) : null}
    </section>
  );
}

function more(list: { count: number; data: unknown[] } | undefined): boolean {
  return (list?.count ?? 0) > (list?.data.length ?? 0);
}

/** Every list of the desk, the place of each TAF and the section it belongs to. */
function useTafLists(organisationId: string, now: Date) {
  const drafts = useTafList(organisationId, {
    size: PAGE_SIZE,
    status: "draft",
  });
  const checked = useTafList(organisationId, {
    size: PAGE_SIZE,
    status: "checked",
  });
  const current = useTafList(organisationId, {
    current: true,
    size: PAGE_SIZE,
  });
  const recent = useTafList(organisationId, { size: PAGE_SIZE });
  const lists = [current, drafts, checked, recent];
  const refetchAll = () => {
    for (const list of lists) list.refetch();
  };
  const readAgain = async (): Promise<TafPlaces> => {
    const fresh = await current.refetch();
    if (fresh.isError || !fresh.data) return null;
    return placesIn(fresh.data.data, [], fresh.dataUpdatedAt, new Date());
  };
  const others = [drafts, checked, recent].flatMap(
    (list) => list.data?.data ?? []
  );
  const places = placesIn(
    current.data?.data ?? [],
    others,
    current.dataUpdatedAt,
    now
  );
  const tafs = new Map<string, TafPublic>();
  for (const taf of [...(current.data?.data ?? []), ...others]) {
    if (!tafs.has(taf.id)) tafs.set(taf.id, taf);
  }
  const sections: Record<TafSection, TafPublic[]> = {
    issued: [],
    recent: [],
    upcoming: [],
    waiting: [],
  };
  for (const taf of tafs.values()) {
    sections[sectionOf(taf, now, places)].push(taf);
  }
  sections.recent.sort((x, y) => y.created_at.localeCompare(x.created_at));

  return {
    denied: lists.some((list) => errorStatus(list.error) === 403),
    failed: lists.some((list) => list.isError),
    isPending: lists.some((list) => list.isPending),
    more: {
      current: places !== null && more(current.data),
      recent: more(recent.data),
      waiting: more(drafts.data) || more(checked.data),
    },
    places,
    readAgain,
    refetchAll,
    sections,
    // What was read stays when a later reading fails: a TAF may be half written.
    unread: lists.some((list) => !list.data),
  };
}

/** The last reading failed, or is too old to say which TAF is in force. */
function ReadingNote({
  failed,
  known,
  onReadAgain,
}: {
  failed: boolean;
  known: boolean;
  onReadAgain: () => void;
}) {
  if (known && !failed) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="alert">
      <p className="text-muted-foreground text-sm">
        {failed ? "The TAFs could not be read again. " : null}
        {known
          ? null
          : "We cannot tell which TAF is in force, so Amend and Cancel are hidden."}
      </p>
      <Button onClick={onReadAgain} size="sm" type="button" variant="outline">
        Read again
      </Button>
    </div>
  );
}

/** An AMD is edited against the TAF it amends, so its end is held fixed. */
function DraftEditor({
  done,
  now,
  organisationId,
  taf,
}: {
  done: () => void;
  now: () => Date;
  organisationId: string;
  taf: TafPublic;
}) {
  const original = useAviationmetGetTaf(
    {
      headers: { "X-Barrels-Organisation": organisationId },
      path: { taf_id: taf.supersedes_id ?? "" },
    },
    { query: { enabled: Boolean(taf.supersedes_id), retry: false } }
  );
  if (taf.supersedes_id) {
    if (original.isPending) return <p role="status">Loading the TAF…</p>;
    if (original.isError || !original.data) {
      return (
        <p role="alert">The TAF this amends could not be loaded. Try again.</p>
      );
    }
  }
  return (
    <TafForm
      draft={taf}
      mode={
        original.data
          ? { kind: "amend", original: original.data }
          : { kind: "new" }
      }
      now={now}
      onCancel={done}
      onSaved={done}
      organisationId={organisationId}
    />
  );
}

interface DeskProps {
  access: TafAccess;
  accessFailed: boolean;
  identityFailed: boolean;
  me: string | null;
  memberships: { organisation: { id: string; name: string } }[];
  now: Date;
  onChooseOrg: (id: string) => void;
  onRetryAccess: () => void;
  organisationId: string;
}

function Header({
  memberships,
  onChooseOrg,
  organisationId,
  children,
}: Pick<DeskProps, "memberships" | "onChooseOrg" | "organisationId"> & {
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-lg font-semibold">TAF desk</h1>
      <div className="flex items-center gap-2">
        {memberships.length > 1 ? (
          <select
            aria-label="Organisation"
            className="border-input bg-background h-9 rounded-md border px-2 text-sm"
            onChange={(e) => onChooseOrg(e.target.value)}
            value={organisationId}
          >
            {memberships.map((m) => (
              <option key={m.organisation.id} value={m.organisation.id}>
                {m.organisation.name}
              </option>
            ))}
          </select>
        ) : null}
        {children}
      </div>
    </div>
  );
}

function NextWindow({ organisationId }: { organisationId: string }) {
  const next = useNextWindow(organisationId);
  if (!next.data) return null;
  return (
    <p className="text-sm">
      Next routine TAF: issue by {formatDesk(next.data.issue_at)}, valid{" "}
      {formatDesk(next.data.valid_from)} to {formatDesk(next.data.valid_to)}.
    </p>
  );
}

function Desk({
  access,
  accessFailed,
  identityFailed,
  me,
  memberships,
  now,
  onChooseOrg,
  onRetryAccess,
  organisationId,
}: DeskProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const next = useNextWindow(organisationId);
  const read = useTafLists(organisationId, now);
  const { places, refetchAll, sections } = read;
  const open = (id: string) => {
    setSelected(id);
    setDrafting(false);
  };

  const headerProps = { memberships, onChooseOrg, organisationId };
  if (read.isPending) {
    return <p role="status">Loading TAFs…</p>;
  }
  if (read.denied || read.unread) {
    return (
      <div>
        <Header {...headerProps} />
        <p role="alert">
          {read.denied
            ? "TAF access needed. Ask a GMS administrator for an aviation met role."
            : "The TAFs could not be loaded."}
        </p>
        {read.denied ? null : (
          <Button onClick={refetchAll} type="button" variant="outline">
            Try again
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Header {...headerProps}>
        {access.canWrite ? (
          <Button
            onClick={() => {
              setDrafting(true);
              setSelected(null);
            }}
            type="button"
          >
            Draft a TAF
          </Button>
        ) : null}
      </Header>
      <NextWindow organisationId={organisationId} />

      {accessFailed ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-muted-foreground text-sm">
            We could not check what you may do, so every action is hidden.
          </p>
          <Button
            onClick={onRetryAccess}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : null}
      {identityFailed ? (
        <p className="text-muted-foreground text-sm" role="alert">
          We could not tell who you are, so Check and Issue stay off. Reload the
          page to try again.
        </p>
      ) : null}

      <ReadingNote
        failed={read.failed}
        known={places !== null}
        onReadAgain={refetchAll}
      />

      {drafting ? (
        <TafForm
          mode={{ kind: "new" }}
          now={() => new Date()}
          onCancel={() => setDrafting(false)}
          onSaved={(id) => {
            setDrafting(false);
            setSelected(id);
            refetchAll();
          }}
          organisationId={organisationId}
          window={next.data}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <Section
            empty={places === null ? "Not known right now" : "No TAFs in force"}
            more={read.more.current}
            now={now}
            onOpen={open}
            places={places}
            tafs={sections.issued}
            title="In force"
          />
          {sections.upcoming.length > 0 ? (
            <Section
              empty=""
              more={false}
              now={now}
              onOpen={open}
              places={places}
              tafs={sections.upcoming}
              title="Issued, not yet valid"
            />
          ) : null}
          <Section
            empty="No drafts waiting"
            more={read.more.waiting}
            now={now}
            onOpen={open}
            places={places}
            tafs={sections.waiting}
            title="Waiting for a check or issue"
          />
          <Section
            empty="No recent TAFs"
            more={read.more.recent}
            now={now}
            onOpen={open}
            places={places}
            tafs={sections.recent}
            title="Recent"
          />
        </div>
        {selected ? (
          <TafPanel
            access={access}
            key={selected}
            me={me}
            now={now}
            onChanged={refetchAll}
            onOpen={open}
            organisationId={organisationId}
            places={places}
            readAgain={read.readAgain}
            renderEditor={(taf, done) => (
              <DraftEditor
                done={done}
                now={() => new Date()}
                organisationId={organisationId}
                taf={taf}
              />
            )}
            tafId={selected}
          />
        ) : null}
      </div>
    </div>
  );
}

export function TafDesk() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = setInterval(tick, TICK_MS);
    // A hidden page or a sleeping computer does not keep time.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const [chosenOrg, setChosenOrg] = useState<string | null>(null);

  const mine = useOrganisationsListMine({ query: { retry: false } });
  // The id the API stores in `drafted_by` and `checked_by` decides who may check and issue.
  const identity = useAuthGetUserMe({ query: { retry: false } });
  const memberships = (mine.data ?? []).filter((m) => m.status === "active");
  const organisationId = chosenOrg ?? startOrganisation(memberships);
  const effective = useAviationmetGetMyAccess(
    { headers: { "X-Barrels-Organisation": organisationId ?? "" } },
    {
      query: {
        enabled: organisationId !== null,
        queryKey: organisationKey(
          aviationmetGetMyAccessQueryKey(),
          organisationId
        ),
        retry: false,
      },
    }
  );

  if (mine.isPending) return <p role="status">Loading…</p>;
  if (mine.isError || organisationId === null) {
    return (
      <p role="alert">
        {mine.isError
          ? "Your organisations could not be loaded."
          : "You are not a member of an organisation with aviation TAFs."}
      </p>
    );
  }

  return (
    <Desk
      access={tafAccess(
        effective.isError ? undefined : effective.data?.permission_keys
      )}
      accessFailed={effective.isError}
      identityFailed={identity.isError}
      key={organisationId}
      me={identity.data?.id ?? null}
      memberships={memberships}
      now={now}
      onChooseOrg={setChosenOrg}
      onRetryAccess={() => effective.refetch()}
      organisationId={organisationId}
    />
  );
}
