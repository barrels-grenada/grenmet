import type { KeyEventPublic, KeyPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { holderOf, KeyState } from "@/components/fleet/key-state";
import {
  BackIn,
  Give,
  KeyFields,
  Lost,
  RetireKey,
} from "@/components/fleet/key-steps";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import type { Colleagues } from "@/lib/fleet/keys";
import { KEY_CONFLICT, loadKey } from "@/lib/fleet/keys";
import { KEY_EVENT_WORDS } from "@/lib/fleet/words";
import { when } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

// No number of a key in the browser's title.
export const metadata: Metadata = { title: "Key" };

/** The steps this person may take from where the key is now. */
function Steps({
  api,
  can,
  item,
  mine,
  others,
}: {
  api: string;
  can: ReadonlySet<string>;
  item: KeyPublic;
  mine: boolean;
  others: Colleagues;
}) {
  const { status } = item;
  const give =
    can.has("fleet.keys.sign_out") &&
    !mine &&
    (status === "out" || (status === "in" && !item.with_tenant));
  return (
    <div className="space-y-4">
      {can.has("fleet.keys.take_back") && status === "out" ? (
        <BackIn api={api} item={item} />
      ) : null}
      {can.has("fleet.keys.report_lost") && status === "lost" ? (
        <BackIn api={api} item={item} />
      ) : null}
      {give ? <Give api={api} item={item} others={others} /> : null}
      {can.has("fleet.keys.report_lost") &&
      (status === "in" || status === "out") ? (
        <Lost api={api} item={item} />
      ) : null}
      {can.has("fleet.keys.retire") &&
      (status === "in" || status === "lost") ? (
        <RetireKey api={api} />
      ) : null}
    </div>
  );
}

function History({ events }: { events: KeyEventPublic[] }) {
  if (events.length === 0) return <p>Nothing happened with this key yet.</p>;
  return (
    <ul className="divide-y">
      {events.map((event) => {
        const holder = holderOf(event);
        return (
          <li className="space-y-1 py-4" key={event.id}>
            <p className="font-medium">
              {KEY_EVENT_WORDS[event.action]}, {when(event.recorded_at)}
              {event.recorded_by_name ? ` by ${event.recorded_by_name}` : ""}
            </p>
            {holder ? <p className="break-words">Holder: {holder}</p> : null}
            {event.offered_to ? (
              <p>
                Offered to{" "}
                {event.offered_to_name ?? "a colleague without a name"}
              </p>
            ) : null}
            {event.note ? (
              <p className="break-words whitespace-pre-wrap">{event.note}</p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export default async function KeyPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const path = `/${org}/keys/${id}`;
  const { userId } = await requireSession(path);
  const base = `/${encodeURIComponent(org)}`;
  const api = `/api/org${base}/keys/${encodeURIComponent(id)}`;
  const conflict = { conflict: KEY_CONFLICT };
  return (
    <ReportFrame
      load={(token) => loadKey(token, org, id)}
      org={org}
      part="Keys and vehicles"
      path={path}
      title="key"
      what="The key"
      words={{
        "key-edit": conflict,
        "key-found": conflict,
        "key-hand-over": conflict,
        "key-lost": conflict,
        "key-retire": conflict,
        "key-sign-out": conflict,
        "key-take-back": conflict,
      }}
    >
      {({ can, events, key: item, others, vehicles }) => {
        const mine = item.holder_user_id === userId;
        const vehicle = vehicles?.find((v) => v.id === item.vehicle_id);
        return (
          <>
            <a className={LINK} href={`${base}/keys`}>
              All keys
            </a>
            <h1 className="text-2xl font-semibold break-words">
              {item.number}
            </h1>
            <KeyState item={item} />
            {item.opens ? (
              <p className="break-words">Opens: {item.opens}</p>
            ) : null}
            {item.note ? (
              <p className="break-words whitespace-pre-wrap">{item.note}</p>
            ) : null}
            {vehicle ? (
              <a
                className={LINK}
                href={`${base}/vehicles/${encodeURIComponent(vehicle.id)}`}
              >
                Its vehicle: {vehicle.number}
              </a>
            ) : null}
            {mine ? (
              <p>
                You have this key. Pass it to a colleague on the page of all
                keys.
              </p>
            ) : null}
            <Steps
              api={api}
              can={can}
              item={item}
              mine={mine}
              others={others}
            />
            {can.has("fleet.keys.write") && item.status !== "retired" ? (
              <details>
                <summary className="hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4">
                  Change the details
                </summary>
                <KeptForm
                  action={`${api}/edit`}
                  className="bg-card mt-3 max-w-xl space-y-4 rounded-md border p-4"
                >
                  <KeyFields
                    item={item}
                    seesPlaces={can.has("fleet.key_places.read")}
                    vehicles={vehicles}
                  />
                  <button className={BUTTON} type="submit">
                    Save the details
                  </button>
                </KeptForm>
              </details>
            ) : null}
            <section aria-label="History" className="space-y-2">
              <h2 className="text-lg font-semibold">History</h2>
              <History events={events} />
            </section>
          </>
        );
      }}
    </ReportFrame>
  );
}
