"use client";

import type { WarningPublic } from "@barrelsgd/api-client";
import {
  aviationmetGetMyAccessQueryKey,
  aviationmetListWarningsQueryKey,
  useAuthGetUserMe,
  useAviationmetGetMyAccess,
  useAviationmetListWarnings,
  useOrganisationsListMine,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useEffect, useState } from "react";
import type { DeskAccess, DeskSection } from "@/lib/aviationmet/warnings";
import {
  countdown,
  deskAccess,
  formatDesk,
  isInForce,
  sectionOf,
  statusLabel,
} from "@/lib/aviationmet/warnings";
import { listTrouble, StaleNotice } from "./desk-lists";
import { WarningPanel } from "./warning-detail";
import { WarningForm } from "./warning-form";

const TICK_MS = 30_000;
const PAGE_SIZE = 50;
const ACTIVE_SIZE = 100;

type ListQuery = NonNullable<
  Parameters<typeof aviationmetListWarningsQueryKey>[0]
>["query"];

/**
 * One list for one organisation. The organisation travels in a header that the
 * generated key leaves out, so it is part of the key here: switching
 * organisation never shows another organisation's cached rows.
 */
function useWarningList(organisationId: string, query: ListQuery) {
  return useAviationmetListWarnings(
    { headers: { "X-Barrels-Organisation": organisationId }, query },
    {
      query: {
        queryKey: [
          ...aviationmetListWarningsQueryKey({ query }),
          { organisationId },
        ] as unknown as ReturnType<typeof aviationmetListWarningsQueryKey>,
        retry: false,
      },
    }
  );
}

function Row({
  now,
  onOpen,
  warning,
}: {
  now: Date;
  onOpen: () => void;
  warning: WarningPublic;
}) {
  return (
    <li className="border-b py-2 last:border-b-0">
      <button
        className="w-full text-left text-sm"
        onClick={onOpen}
        type="button"
      >
        <span className="font-medium">
          {warning.aerodrome} {warning.phenomenon.replaceAll("_", " ")}
        </span>{" "}
        <span>{statusLabel(warning, now)}</span>
        {isInForce(warning, now) ? (
          <span className="text-muted-foreground">
            {" "}
            · {countdown(warning.valid_to, now)}
          </span>
        ) : null}
        <span className="text-muted-foreground block text-xs">
          {formatDesk(warning.valid_from)} to {formatDesk(warning.valid_to)}
        </span>
        <span className="block font-mono text-xs">{warning.text}</span>
      </button>
    </li>
  );
}

function Section({
  empty,
  more,
  now,
  onOpen,
  title,
  warnings,
}: {
  empty: string;
  more: boolean;
  now: Date;
  onOpen: (id: string) => void;
  title: string;
  warnings: WarningPublic[];
}) {
  return (
    <section aria-label={title}>
      <h2 className="text-sm font-medium">{title}</h2>
      {warnings.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <ul>
          {warnings.map((w) => (
            <Row key={w.id} now={now} onOpen={() => onOpen(w.id)} warning={w} />
          ))}
        </ul>
      )}
      {more ? (
        <p className="text-muted-foreground text-xs">
          More warnings exist than are shown here.
        </p>
      ) : null}
    </section>
  );
}

interface DeskProps {
  access: DeskAccess;
  accessFailed: boolean;
  drafting: boolean;
  identityFailed: boolean;
  me: string | null;
  memberships: { organisation: { id: string; name: string } }[];
  now: Date;
  onChooseOrg: (id: string) => void;
  onRetryAccess: () => void;
  organisationId: string;
  selected: string | null;
  setDrafting: (value: boolean) => void;
  setSelected: (value: string | null) => void;
}

/** The organisation switcher; shown with the desk and with a refusal, so a user can leave an organisation that refuses them. */
function OrgPicker({
  memberships,
  onChoose,
  organisationId,
}: {
  memberships: DeskProps["memberships"];
  onChoose: (id: string) => void;
  organisationId: string;
}) {
  if (memberships.length < 2) {
    return null;
  }
  return (
    <select
      aria-label="Organisation"
      className="border-input bg-background h-9 rounded-md border px-2 text-sm"
      onChange={(e) => onChoose(e.target.value)}
      value={organisationId}
    >
      {memberships.map((m) => (
        <option key={m.organisation.id} value={m.organisation.id}>
          {m.organisation.name}
        </option>
      ))}
    </select>
  );
}

function count(list: { count: number; data: unknown[] } | undefined): boolean {
  return (list?.count ?? 0) > (list?.data.length ?? 0);
}

function Desk({
  access,
  accessFailed,
  onRetryAccess,
  drafting,
  identityFailed,
  me,
  memberships,
  now,
  onChooseOrg,
  organisationId,
  selected,
  setDrafting,
  setSelected,
}: DeskProps) {
  const active = useWarningList(organisationId, {
    active: true,
    size: ACTIVE_SIZE,
  });
  const drafts = useWarningList(organisationId, {
    size: PAGE_SIZE,
    status: "draft",
  });
  const checked = useWarningList(organisationId, {
    size: PAGE_SIZE,
    status: "checked",
  });
  const recent = useWarningList(organisationId, { size: PAGE_SIZE });
  // Issued warnings whose validity starts later are in no "active" answer.
  const issued = useWarningList(organisationId, {
    size: PAGE_SIZE,
    status: "issued",
  });
  const lists = [active, issued, drafts, checked, recent];
  const refetchAll = () => {
    for (const list of lists) list.refetch();
  };
  const open = (id: string) => {
    setSelected(id);
    setDrafting(false);
  };

  if (lists.some((list) => list.isPending)) {
    return <p role="status">Loading warnings…</p>;
  }
  const trouble = listTrouble(lists);
  const denied = trouble === "denied";
  if (denied || trouble === "failed") {
    return (
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">Aviation warnings</h1>
          <OrgPicker
            memberships={memberships}
            onChoose={(id) => {
              setSelected(null);
              onChooseOrg(id);
            }}
            organisationId={organisationId}
          />
        </div>
        <p role="alert">
          {denied
            ? "Aviation warnings access needed. Ask a GMS administrator for an aviation met role."
            : "The warnings could not be loaded."}
        </p>
        {denied ? null : (
          <Button onClick={refetchAll} type="button" variant="outline">
            Try again
          </Button>
        )}
      </div>
    );
  }

  // Every warning any query returned lands in exactly one section.
  const byId = new Map<string, WarningPublic>();
  for (const list of lists) {
    for (const w of list.data?.data ?? []) byId.set(w.id, w);
  }
  const sections: Record<DeskSection, WarningPublic[]> = {
    in_force: [],
    recent: [],
    upcoming: [],
    waiting: [],
  };
  for (const w of byId.values()) sections[sectionOf(w, now)].push(w);
  sections.recent.sort((x, y) => y.created_at.localeCompare(x.created_at));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Aviation warnings</h1>
        <div className="flex items-center gap-2">
          <OrgPicker
            memberships={memberships}
            onChoose={(id) => {
              setSelected(null);
              onChooseOrg(id);
            }}
            organisationId={organisationId}
          />
          <Button
            onClick={() => {
              setDrafting(true);
              setSelected(null);
            }}
            type="button"
          >
            Draft a warning
          </Button>
        </div>
      </div>

      {accessFailed ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-muted-foreground text-sm">
            We could not check what you may do, so Check, Issue and Cancel are
            hidden.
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

      <StaleNotice onRetry={refetchAll} trouble={trouble} />

      {drafting ? (
        <WarningForm
          now={() => new Date()}
          onCancel={() => setDrafting(false)}
          onCreated={(id) => {
            setDrafting(false);
            setSelected(id);
            refetchAll();
          }}
          onNoAnswer={refetchAll}
          organisationId={organisationId}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <Section
            empty="No warnings in force"
            more={count(active.data)}
            now={now}
            onOpen={open}
            title="In force"
            warnings={sections.in_force}
          />
          {sections.upcoming.length > 0 || count(issued.data) ? (
            <Section
              empty=""
              more={count(issued.data)}
              now={now}
              onOpen={open}
              title="Issued, not yet valid"
              warnings={sections.upcoming}
            />
          ) : null}
          <Section
            empty="No drafts waiting"
            more={count(drafts.data) || count(checked.data)}
            now={now}
            onOpen={open}
            title="Waiting for a check or issue"
            warnings={sections.waiting}
          />
          <Section
            empty="No recent warnings"
            more={count(recent.data)}
            now={now}
            onOpen={open}
            title="Recent"
            warnings={sections.recent}
          />
        </div>
        {selected ? (
          <WarningPanel
            access={access}
            key={selected}
            me={me}
            now={now}
            onChanged={refetchAll}
            organisationId={organisationId}
            warningId={selected}
          />
        ) : null}
      </div>
    </div>
  );
}

export function WarningsDesk() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const [chosenOrg, setChosenOrg] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);

  const mine = useOrganisationsListMine({ query: { retry: false } });
  // The signed-in user's id is the id the API stores in `drafted_by` and
  // `checked_by` (the same user row), so it decides who may check and issue.
  const identity = useAuthGetUserMe({ query: { retry: false } });
  const memberships = (mine.data ?? []).filter((m) => m.status === "active");
  const organisationId = chosenOrg ?? memberships[0]?.organisation.id ?? null;
  // The keys are the caller's in this organisation, so the key names it.
  const effective = useAviationmetGetMyAccess(
    { headers: { "X-Barrels-Organisation": organisationId ?? "" } },
    {
      query: {
        enabled: organisationId !== null,
        queryKey: [
          ...aviationmetGetMyAccessQueryKey(),
          { organisationId },
        ] as unknown as ReturnType<typeof aviationmetGetMyAccessQueryKey>,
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
          : "You are not a member of an organisation with aviation warnings."}
      </p>
    );
  }

  return (
    <Desk
      access={deskAccess(
        effective.isError ? undefined : effective.data?.permission_keys
      )}
      accessFailed={effective.isError}
      drafting={drafting}
      identityFailed={identity.isError}
      key={organisationId}
      me={identity.data?.id ?? null}
      memberships={memberships}
      now={now}
      onChooseOrg={setChosenOrg}
      onRetryAccess={() => effective.refetch()}
      organisationId={organisationId}
      selected={selected}
      setDrafting={setDrafting}
      setSelected={setSelected}
    />
  );
}
