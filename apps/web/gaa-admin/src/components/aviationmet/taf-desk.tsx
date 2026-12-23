"use client";

import type { TafPublic } from "@barrelsgd/api-client";
import {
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
  MAX_START_AHEAD_MS,
  placesOf,
  sectionOf,
  statusLabel,
  tafAccess,
  VALIDITY_MS,
} from "@/lib/aviationmet/taf";
import { errorStatus, formatDesk } from "@/lib/aviationmet/warnings";
import { startOrganisation } from "@/lib/start-organisation";
import { ReportCheckLine } from "./report-check";
import type { TafView } from "./taf-detail";
import { REPORT_REFRESH_MS, TafPanel } from "./taf-detail";
import { TafForm } from "./taf-form";

const TICK_MS = 30_000;
const PAGE_SIZE = 50;

type ListQuery = NonNullable<
  Parameters<typeof useAviationmetListTafs>[0]
>["query"];

function useTafList(organisationId: string, query: ListQuery) {
  return useAviationmetListTafs(
    { headers: { "X-Barrels-Organisation": organisationId }, query },
    { query: { refetchInterval: REPORT_REFRESH_MS, retry: false } }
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
        <span>{statusLabel(taf, now, places.get(taf.id))}</span>
        <span className="text-muted-foreground block text-xs">
          {formatDesk(taf.valid_from)} to {formatDesk(taf.valid_to)}
        </span>
        <ReportCheckLine check={taf.report_check} />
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

/**
 * The newest come first. A TAF begins at most 24 hours after it is drafted, so what is
 * older than the last one shown can only run for as long as that one could.
 */
function moreOpen(
  list: { count: number; data: TafPublic[] } | undefined,
  now: Date
): boolean {
  const last = list?.data.at(-1);
  if (!(more(list) && last)) return false;
  const longest = MAX_START_AHEAD_MS + VALIDITY_MS;
  return Date.parse(last.created_at) + longest > now.getTime();
}

/** Every list as one, and where each issued TAF stands. */
function viewOf(
  lists: ({ data: TafPublic[] } | undefined)[],
  now: Date
): TafView {
  const byId = new Map<string, TafPublic>();
  for (const list of lists) {
    for (const taf of list?.data ?? []) byId.set(taf.id, taf);
  }
  const tafs = [...byId.values()];
  return { places: placesOf(tafs, now), tafs };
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
  const next = useAviationmetNextTafWindow(
    { headers: { "X-Barrels-Organisation": organisationId } },
    { query: { retry: false } }
  );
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
  const drafts = useTafList(organisationId, {
    size: PAGE_SIZE,
    status: "draft",
  });
  const checked = useTafList(organisationId, {
    size: PAGE_SIZE,
    status: "checked",
  });
  const issued = useTafList(organisationId, {
    size: PAGE_SIZE,
    status: "issued",
  });
  const recent = useTafList(organisationId, { size: PAGE_SIZE });
  const next = useAviationmetNextTafWindow(
    { headers: { "X-Barrels-Organisation": organisationId } },
    { query: { retry: false } }
  );
  const lists = [drafts, checked, issued, recent];
  const refetchAll = () => {
    for (const list of lists) list.refetch();
  };
  const readAgain = async () => {
    const fresh = await Promise.all(lists.map((list) => list.refetch()));
    if (fresh.some((list) => list.isError)) return null;
    return viewOf(
      fresh.map((list) => list.data),
      new Date()
    );
  };
  const open = (id: string) => {
    setSelected(id);
    setDrafting(false);
  };

  const headerProps = { memberships, onChooseOrg, organisationId };
  if (lists.some((list) => list.isPending)) {
    return <p role="status">Loading TAFs…</p>;
  }
  const failed = lists.find((list) => list.isError);
  if (failed) {
    const denied = errorStatus(failed.error) === 403;
    return (
      <div>
        <Header {...headerProps} />
        <p role="alert">
          {denied
            ? "TAF access needed. Ask a GMS administrator for an aviation met role."
            : "The TAFs could not be loaded."}
        </p>
        {denied ? null : (
          <Button onClick={refetchAll} type="button" variant="outline">
            Try again
          </Button>
        )}
      </div>
    );
  }

  const view = viewOf(
    lists.map((list) => list.data),
    now
  );
  const { places } = view;
  const sections: Record<TafSection, TafPublic[]> = {
    issued: [],
    recent: [],
    upcoming: [],
    waiting: [],
  };
  for (const taf of view.tafs) sections[sectionOf(taf, now, places)].push(taf);
  sections.recent.sort((x, y) => y.created_at.localeCompare(x.created_at));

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
            empty="No TAFs in force"
            more={moreOpen(issued.data, now)}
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
            more={more(drafts.data) || more(checked.data)}
            now={now}
            onOpen={open}
            places={places}
            tafs={sections.waiting}
            title="Waiting for a check or issue"
          />
          <Section
            empty="No recent TAFs"
            more={more(recent.data)}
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
            readAgain={readAgain}
            renderEditor={(taf, done) => (
              <DraftEditor
                done={done}
                now={() => new Date()}
                organisationId={organisationId}
                taf={taf}
              />
            )}
            tafId={selected}
            view={view}
          />
        ) : null}
      </div>
    </div>
  );
}

export function TafDesk() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const [chosenOrg, setChosenOrg] = useState<string | null>(null);

  const mine = useOrganisationsListMine({ query: { retry: false } });
  // The id the API stores in `drafted_by` and `checked_by` decides who may check and issue.
  const identity = useAuthGetUserMe({ query: { retry: false } });
  const memberships = (mine.data ?? []).filter((m) => m.status === "active");
  const organisationId = chosenOrg ?? startOrganisation(memberships);
  const effective = useAviationmetGetMyAccess(
    { headers: { "X-Barrels-Organisation": organisationId ?? "" } },
    { query: { enabled: organisationId !== null, retry: false } }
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
