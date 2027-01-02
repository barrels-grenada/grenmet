import type {
  OpsLogHandoverItem,
  OpsLogHandoverPublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { FlashNotice } from "@/components/flash-notice";
import { HandoverWarnings } from "@/components/handover-warnings";
import { Shell } from "@/components/shell";
import { WriterField, WriterProvider } from "@/components/writer";
import { HANDOVER_CONFLICTS, loadHandover } from "@/lib/handover";
import { menuFor } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { shortDay } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Shift handover" };

const LINK =
  "hover:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm";
const BUTTON =
  "bg-primary text-primary-foreground min-h-11 rounded-md px-4 text-sm font-medium";

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

/** Two updates can carry the same text and second; the list needs them apart. */
function keyed(updates: OpsLogHandoverItem["updates"]) {
  const seen = new Map<string, number>();
  return updates.map((update) => {
    const base = `${update.created_at} ${update.text}`;
    const nth = seen.get(base) ?? 0;
    seen.set(base, nth + 1);
    return { ...update, key: `${base} ${nth}` };
  });
}

/** Who wrote it and where, then who does it and by when. */
function facts(item: OpsLogHandoverItem) {
  return [
    when(item.occurred_at),
    item.automatic ? "Automatic entry" : (item.author_name ?? "Unknown"),
    item.category,
    item.location,
    item.private ? "Private" : null,
    item.owner_name ? `for ${item.owner_name}` : null,
    item.team ? `team ${item.team}` : null,
    item.due_on ? `by ${shortDay(item.due_on)}` : null,
    item.started && !item.closed_at ? "in progress" : null,
    item.late ? "LATE" : null,
  ]
    .filter(Boolean)
    .join(", ");
}

function Ending({ item }: { item: OpsLogHandoverItem }) {
  if (!item.closed_at) return null;
  return (
    <p className="text-muted-foreground text-xs">
      {item.dropped_reason ? "Dropped" : "Closed"} {when(item.closed_at)} by{" "}
      {item.closed_by_name ?? "unknown"}
      {item.dropped_reason ? `: ${item.dropped_reason}` : ""}
    </p>
  );
}

function HandoverRow({
  base,
  item,
}: {
  base: string;
  item: OpsLogHandoverItem;
}) {
  return (
    <li className="bg-card rounded-md border p-3">
      <p className="text-muted-foreground text-xs">{facts(item)}</p>
      <a
        className="block py-1 text-sm whitespace-pre-wrap underline underline-offset-2 max-lg:min-h-11 max-lg:content-center"
        href={`${base}/log/entries/${encodeURIComponent(item.entry_id)}`}
      >
        {item.text}
      </a>
      {item.edited_since ? (
        <p className="text-destructive text-sm">
          Edited since this handover was made. Open the entry.
        </p>
      ) : null}
      {item.updates_omitted > 0 ? (
        <p className="text-muted-foreground text-xs">
          {item.updates_omitted} earlier updates are in the log.
        </p>
      ) : null}
      {item.updates.length > 0 ? (
        <ul aria-label="Updates" className="border-l pl-3 text-sm break-words">
          {keyed(item.updates).map((u) => (
            <li className="whitespace-pre-wrap" key={u.key}>
              {when(u.created_at)}, {u.author_name ?? "Unknown"}: {u.text}
            </li>
          ))}
        </ul>
      ) : null}
      <Ending item={item} />
    </li>
  );
}

function Items({
  base,
  empty,
  items,
  omitted,
  title,
  total,
}: {
  base: string;
  empty: string;
  items: OpsLogHandoverItem[];
  omitted: number;
  title: string;
  total: number;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="font-semibold">
        {title} ({total})
      </h2>
      {omitted > 0 ? (
        <p className="border-destructive rounded-md border px-4 py-2 text-sm">
          Too many to list: {omitted} more are in the log, not here.
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <HandoverRow base={base} item={item} key={item.entry_id} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Acknowledgement({
  api,
  handover,
}: {
  api: string;
  handover: OpsLogHandoverPublic;
}) {
  if (handover.withdrawn_at) {
    return (
      <p className="border-destructive rounded-md border px-4 py-2 text-sm">
        Withdrawn {when(handover.withdrawn_at)}. It cannot be acknowledged.
      </p>
    );
  }
  if (handover.acknowledged_at) {
    return (
      <p className="border-primary rounded-md border px-4 py-2 text-sm">
        Acknowledged by {handover.acknowledged_by_name ?? "unknown"},{" "}
        {when(handover.acknowledged_at)}
      </p>
    );
  }
  if (handover.created_by_me) {
    return (
      <form
        action={`${api}/take-back`}
        autoComplete="off"
        className="space-y-2"
        method="post"
      >
        <WriterField />
        <p className="text-muted-foreground text-sm">
          Waiting for the next shift to acknowledge. Someone else has to do it.
          Made a mistake? Withdraw it and make another; it stays on record.
        </p>
        <button className={LINK} type="submit">
          Withdraw this handover
        </button>
      </form>
    );
  }
  return (
    <form
      action={`${api}/acknowledge`}
      autoComplete="off"
      className="space-y-2"
      method="post"
    >
      <WriterField />
      <p className="text-sm">
        Acknowledging records your name and the time. It cannot be undone.
      </p>
      <button className={BUTTON} type="submit">
        Acknowledge handover
      </button>
    </form>
  );
}

export default async function HandoverPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const here = `/${org}/log/handovers/${id}`;
  const flash = flashOn(await cookies(), here);
  const session = await requireSession(here);
  const menuRead = menuFor(session.accessToken, org);
  const result = await loadHandover(session.accessToken, org, id);
  const menu = await menuRead;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  const api = `/api/org/${encodeURIComponent(org)}/handovers/${encodeURIComponent(id)}`;
  const notice = noticeFromFlash(flash, {
    close: {
      ok: "Handover acknowledged.",
      conflict: HANDOVER_CONFLICTS.acknowledge,
    },
    "handover-withdraw": {
      conflict: HANDOVER_CONFLICTS.takeBack,
    },
  });

  if (result.kind !== "ok") {
    return (
      <Shell
        account={session.userId}
        email={session.email}
        menu={menu}
        name={session.name}
        org={org}
        title="Shift handover"
      >
        <FlashNotice notice={notice} />
        <p role="alert">
          {result.kind === "no-access"
            ? "The ops log is not switched on for this organisation, or your role does not include it."
            : "The handover could not be loaded. Try again in a moment."}
        </p>
      </Shell>
    );
  }
  const { handover } = result;

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={menu}
      name={session.name}
      org={org}
      title={`${result.organisationName}, shift handover`}
    >
      <div className="flex flex-wrap gap-2">
        <a
          className={LINK}
          href={`${base}/log/handovers?log=${encodeURIComponent(handover.log_id)}`}
        >
          All handovers
        </a>
        <a className={LINK} download href={`${api}/pdf`}>
          Download PDF
        </a>
        <a
          className={LINK}
          href={`${base}/actions?kind=opslog.handover&id=${encodeURIComponent(id)}#new`}
        >
          Write an action
        </a>
      </div>
      <FlashNotice notice={notice} />
      <div>
        <h1 className="text-xl font-semibold">{handover.log_name}</h1>
        <p className="text-muted-foreground text-sm">
          Shift {when(handover.period_from)} to {when(handover.period_to)},
          Grenada time. Handed over by {handover.created_by_name ?? "unknown"},{" "}
          {when(handover.created_at)}.
        </p>
      </div>
      {handover.withdrawn_at ? null : <HandoverWarnings handover={handover} />}
      {handover.note ? (
        <section aria-label="Note" className="bg-card rounded-md border p-3">
          <h2 className="font-semibold">Note</h2>
          <p className="text-muted-foreground text-xs">
            Every reader of this handover sees the note.
          </p>
          <p className="text-sm break-words whitespace-pre-wrap">
            {handover.note}
          </p>
        </section>
      ) : null}
      {handover.open_items_since > 0 ? (
        <p
          className="border-destructive rounded-md border px-4 py-2 text-sm"
          role="alert"
        >
          {handover.open_items_since === 1
            ? "1 item was opened or reopened after this handover was made and is not listed as open."
            : `${handover.open_items_since} items were opened or reopened after this handover was made and are not listed as open.`}{" "}
          Check the log, or ask for a new handover.
        </p>
      ) : null}
      <Items
        base={base}
        empty="No open items."
        items={handover.open_items}
        omitted={handover.open_omitted}
        title="Open items"
        total={handover.open_count}
      />
      <Items
        base={base}
        empty="Nothing was closed."
        items={handover.closed_items}
        omitted={handover.closed_omitted}
        title="Closed in this shift"
        total={handover.closed_count}
      />
      <WriterProvider id={session.userId}>
        <Acknowledgement api={api} handover={handover} />
      </WriterProvider>
    </Shell>
  );
}
