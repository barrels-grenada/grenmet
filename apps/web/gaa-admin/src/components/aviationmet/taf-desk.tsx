"use client";

import type { TafPublic } from "@barrelsgd/api-client";
import {
  aviationmetGetMyAccessQueryKey,
  aviationmetGetTafQueryOptions,
  aviationmetListTafs,
  aviationmetListTafsQueryKey,
  aviationmetListTafsQueryOptions,
  aviationmetNextTafWindowQueryKey,
  aviationmetNextTafWindowQueryOptions,
  useAuthGetUserMe,
  useAviationmetGetMyAccess,
  useAviationmetGetTaf,
  useAviationmetListTafs,
  useAviationmetNextTafWindow,
  useOrganisationsListMine,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { TafAccess, TafPlaces, TafSection } from "@/lib/aviationmet/taf";
import {
  placesIn,
  sectionOf,
  statusLabel,
  tafAccess,
} from "@/lib/aviationmet/taf";
import { errorStatus, formatDesk } from "@/lib/aviationmet/warnings";
import { BACKGROUND_READ } from "@/lib/background-request";
import { organisationKey } from "@/lib/organisation-key";
import { startOrganisation } from "@/lib/start-organisation";
import { ReportCheckLine } from "./report-check";
import { ON_RETURN, TafPanel } from "./taf-detail";
import { TafForm } from "./taf-form";
import { TafIssueTimeSetting } from "./taf-issue-time";

const PAGE_SIZE = 50;
const TICK_MS = 30_000;
const ACCESS_NEEDED =
  "TAF access needed. Ask a GMS administrator for an aviation met role.";

type ListQuery = NonNullable<
  Parameters<typeof aviationmetListTafsQueryKey>[0]
>["query"];

const LISTS = {
  checked: { size: PAGE_SIZE, status: "checked" },
  current: { current: true, size: PAGE_SIZE },
  drafts: { size: PAGE_SIZE, status: "draft" },
  recent: { size: PAGE_SIZE },
} as const satisfies Record<string, ListQuery>;

/**
 * The way to the plain-text composer, which needs no TAF desk access. Quiet
 * beside the title; `forward` when the desk cannot be used.
 */
function PlainTextLink({ forward = false }: { forward?: boolean }) {
  return (
    <Link
      className={`text-sm underline underline-offset-4 ${forward ? "text-primary" : "text-muted-foreground"}`}
      href="/wxproducts/aviation?kind=TAF"
    >
      Write as plain text
    </Link>
  );
}

function listKey(organisationId: string, query: ListQuery) {
  return organisationKey(
    aviationmetListTafsQueryKey({ query }),
    organisationId
  );
}

function nextWindowKey(organisationId: string) {
  return organisationKey(aviationmetNextTafWindowQueryKey(), organisationId);
}

function useTafList(organisationId: string, query: ListQuery) {
  return useAviationmetListTafs(
    { headers: { "X-Barrels-Organisation": organisationId }, query },
    { query: { ...ON_RETURN, queryKey: listKey(organisationId, query) } }
  );
}

function useNextWindow(organisationId: string) {
  return useAviationmetNextTafWindow(
    { headers: { "X-Barrels-Organisation": organisationId } },
    { query: { ...ON_RETURN, queryKey: nextWindowKey(organisationId) } }
  );
}

/**
 * A TAF comes into force and ends by the clock, a report comes at any time, and other
 * people issue TAFs too. These reads say that nobody asked for them, or an unattended
 * page would keep its session alive (#2915); `refetchInterval` cannot say it.
 */
function useTimedReads(organisationId: string, opened: string | null) {
  const client = useQueryClient();
  useEffect(() => {
    const headers = {
      ...BACKGROUND_READ,
      "X-Barrels-Organisation": organisationId,
    };
    const now = { retry: false, staleTime: 0 } as const;
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      for (const query of Object.values(LISTS)) {
        // prefetchQuery never rejects: the next tick reads again.
        void client.prefetchQuery({
          ...aviationmetListTafsQueryOptions({ headers, query }),
          ...now,
          queryKey: listKey(organisationId, query),
        });
      }
      void client.prefetchQuery({
        ...aviationmetNextTafWindowQueryOptions({ headers }),
        ...now,
        queryKey: nextWindowKey(organisationId),
      });
      if (opened === null) return;
      client.prefetchQuery({
        ...aviationmetGetTafQueryOptions({ headers, path: { taf_id: opened } }),
        ...now,
      });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [client, opened, organisationId]);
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
        {places?.get(taf.id) === "in_force" ? (
          <ReportCheckLine check={taf.report_check} />
        ) : null}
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
function useTafLists(organisationId: string, opened: string | null, now: Date) {
  const client = useQueryClient();
  useTimedReads(organisationId, opened);
  const drafts = useTafList(organisationId, LISTS.drafts);
  const checked = useTafList(organisationId, LISTS.checked);
  const current = useTafList(organisationId, LISTS.current);
  const recent = useTafList(organisationId, LISTS.recent);
  const lists = [current, drafts, checked, recent];
  const refetchAll = () => {
    for (const list of lists) list.refetch();
  };
  // Not through the query library, which can hold it (lib/read-before-sending.ts).
  const readAgain = async (signal: AbortSignal): Promise<TafPlaces> => {
    const fresh = await aviationmetListTafs({
      headers: { "X-Barrels-Organisation": organisationId },
      query: LISTS.current,
      signal,
      throwOnError: true,
    }).unwrap();
    const at = new Date();
    client.setQueryData(listKey(organisationId, LISTS.current), fresh);
    return placesIn(fresh.data, [], at.getTime(), at);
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
    tafs,
    // What was read stays when a later reading fails: a TAF may be half written.
    unread: lists.some((list) => !list.data),
  };
}

/** The last reading failed, or is too old to say which TAF is in force. */
function ReadingNote({
  denied,
  failed,
  known,
  onReadAgain,
}: {
  denied: boolean;
  failed: boolean;
  known: boolean;
  onReadAgain: () => void;
}) {
  if (known && !failed) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="alert">
      <p className="text-muted-foreground text-sm">
        {failed ? "The TAFs could not be read again. " : null}
        {denied ? `${ACCESS_NEEDED} ` : null}
        {known
          ? null
          : "We cannot tell which TAF is in force, so Amend and Cancel are off."}
      </p>
      <Button onClick={onReadAgain} size="sm" type="button" variant="outline">
        Read again
      </Button>
      {denied ? <PlainTextLink forward /> : null}
    </div>
  );
}

/** An AMD is edited against the TAF it amends, so its end is held fixed. */
function DraftEditor({
  codeRules,
  done,
  now,
  organisationId,
  taf,
}: {
  codeRules: boolean;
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
    if (!original.data) {
      return (
        <p role="alert">The TAF this amends could not be loaded. Try again.</p>
      );
    }
  }
  return (
    <TafForm
      codeRules={codeRules}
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
  issueTimeSetting: boolean;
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
  plainText = true,
  children,
}: Pick<DeskProps, "memberships" | "onChooseOrg" | "organisationId"> & {
  children?: React.ReactNode;
  /** Off where the message below already offers the link. */
  plainText?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-lg font-semibold">TAF</h1>
      <div className="flex flex-wrap items-center gap-2">
        {plainText ? <PlainTextLink /> : null}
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
  const { issue_at: due, issue_from: opens } = next.data;
  return (
    <p className="text-sm">
      Next routine TAF: issue{" "}
      {opens && opens < due ? `from ${formatDesk(opens)} and ` : ""}by{" "}
      {formatDesk(due)}, valid {formatDesk(next.data.valid_from)} to{" "}
      {formatDesk(next.data.valid_to)}.
    </p>
  );
}

function Desk({
  access,
  accessFailed,
  identityFailed,
  issueTimeSetting,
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
  const read = useTafLists(organisationId, selected, now);
  const { places, refetchAll, sections } = read;
  const open = (id: string) => {
    setSelected(id);
    setDrafting(false);
  };

  const headerProps = { memberships, onChooseOrg, organisationId };
  if (read.isPending) {
    return (
      <div className="space-y-2">
        <Header {...headerProps} />
        <p role="status">Loading TAFs…</p>
      </div>
    );
  }
  // Once they were read, a form may be open: a later failure is a note above it.
  if (read.unread) {
    return (
      <div className="space-y-2">
        <Header {...headerProps} plainText={false} />
        <p role="alert">
          {read.denied ? ACCESS_NEEDED : "The TAFs could not be loaded."}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {read.denied ? null : (
            <Button onClick={refetchAll} type="button" variant="outline">
              Try again
            </Button>
          )}
          <PlainTextLink forward />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Header {...headerProps} plainText={!read.denied}>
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
      <div className="space-y-2">
        <NextWindow organisationId={organisationId} />
        {issueTimeSetting ? (
          <TafIssueTimeSetting
            canManage={access.canManage}
            onChanged={() => {
              refetchAll();
              next.refetch();
            }}
            organisationId={organisationId}
          />
        ) : null}
      </div>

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
        denied={read.denied}
        failed={read.failed}
        known={places !== null}
        onReadAgain={refetchAll}
      />

      {drafting ? (
        <TafForm
          codeRules={issueTimeSetting}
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
            listed={read.tafs.get(selected)}
            me={me}
            now={now}
            onChanged={refetchAll}
            onOpen={open}
            organisationId={organisationId}
            places={places}
            readAgain={read.readAgain}
            renderEditor={(taf, done) => (
              <DraftEditor
                codeRules={issueTimeSetting}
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

export function TafDesk({
  issueTimeSetting = false,
}: {
  /** Whether the office can choose when its TAFs go out. */
  issueTimeSetting?: boolean;
}) {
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

  if (mine.isPending || organisationId === null) {
    return (
      <div className="space-y-2">
        <h1 className="text-lg font-semibold">TAF</h1>
        {mine.isPending ? (
          <p role="status">Loading…</p>
        ) : (
          <p role="alert">
            {mine.data
              ? "You are not a member of an organisation with aviation TAFs."
              : "Your organisations could not be loaded."}
          </p>
        )}
        <PlainTextLink forward />
      </div>
    );
  }

  return (
    <Desk
      access={tafAccess(effective.data?.permission_keys)}
      accessFailed={effective.isError && !effective.data}
      identityFailed={identity.isError && !identity.data}
      issueTimeSetting={issueTimeSetting}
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
