import { randomUUID } from "node:crypto";
import type {
  PaginatedResponseTenancyItemPublic,
  TenancyDocumentPublic,
  TenancyItemPublic,
  TenancyListing,
} from "@barrelsgd/api-client";
import { TriangleAlert } from "lucide-react";
import { BUTTON, LINK } from "@/components/controls";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { AddDocument } from "@/components/tenancies/documents";
import { Choice, Text } from "@/components/tenancies/fields";
import { Pages } from "@/components/tickets/parts";
import { grenadaToday } from "@/lib/log-day";
import { longDay, when } from "@/lib/report-format";
import {
  DOCUMENT_WORDS,
  ITEM_WORDS,
  insuredUntil,
  overdue,
  running,
} from "@/lib/tenancies/words";

type Can = ReadonlySet<string>;

const out = (item: TenancyItemPublic) => !(item.returned_at || item.lost_at);

/** Start, notice and end: only the step that is possible now. */
export function Moves({
  api,
  can,
  lease,
  outstandingCount,
}: Readonly<{
  api: string;
  can: Can;
  lease: TenancyListing;
  /** Null for a person who may not see what is out. */
  outstandingCount: number | null;
}>) {
  if (lease.status === "draft" && can.has("tenancies.leases.activate")) {
    return lease.end_date <= grenadaToday() ? (
      <p>The period of this draft is over, so it cannot start.</p>
    ) : (
      <KeptForm action={`${api}/start`}>
        <p>
          Starting it reserves the unit from {longDay(lease.start_date)} to{" "}
          {longDay(lease.end_date)}. The dates cannot be changed after that.
        </p>
        <button className={BUTTON} type="submit">
          Start the tenancy
        </button>
      </KeptForm>
    );
  }
  if (lease.status === "active" && can.has("tenancies.leases.notice")) {
    return (
      <Fold title="Record that notice was given">
        <KeptForm action={`${api}/notice`} className={CARD}>
          <p>
            The dates stay reserved. The agreed notice is {lease.notice_days}{" "}
            days. This cannot be taken back.
          </p>
          <button className={BUTTON} type="submit">
            Record the notice
          </button>
        </KeptForm>
      </Fold>
    );
  }
  if (lease.status === "ending" && can.has("tenancies.leases.end")) {
    const left = outstandingCount ?? 0;
    return (
      <Fold title="End the tenancy">
        <KeptForm action={`${api}/end`} className={CARD} comesBack>
          {overdue(lease, grenadaToday()) ? null : (
            <p>
              The agreed end date is {longDay(lease.end_date)}. Ending it today
              makes the unit free now.
            </p>
          )}
          {left > 0 ? (
            <p>
              {left === 1 ? "One entry is" : `${left} entries are`} still out.
              Take the keys and equipment back first, or say why not.
            </p>
          ) : null}
          <Text
            hint={
              outstandingCount === null
                ? "Needed when keys or equipment are still out."
                : undefined
            }
            label="Reason"
            most={500}
            name="reason"
            optional={left === 0}
          />
          <button className={BUTTON} type="submit">
            End the tenancy
          </button>
        </KeptForm>
      </Fold>
    );
  }
  return null;
}

function Insured({
  documents,
  lease,
}: Readonly<{ documents: TenancyDocumentPublic[]; lease: TenancyListing }>) {
  const until = insuredUntil(documents);
  if (until && until >= grenadaToday()) {
    return <p>Insured until {longDay(until)}.</p>;
  }
  return running(lease) ? (
    <p className="flex items-center gap-1.5 font-semibold">
      <TriangleAlert aria-hidden="true" className="size-5 shrink-0" />
      {until
        ? `The insurance ended on ${longDay(until)}.`
        : "No insurance is recorded."}
    </p>
  ) : null;
}

export function Documents({
  api,
  can,
  documents,
  lease,
  photos,
}: Readonly<{
  api: string;
  can: Can;
  documents: TenancyDocumentPublic[];
  lease: TenancyListing;
  photos: string;
}>) {
  return (
    <section aria-labelledby="documents" className="space-y-3">
      <h2 className="text-lg font-semibold" id="documents">
        Documents
      </h2>
      <Insured documents={documents} lease={lease} />
      {documents.length === 0 ? <p>No documents yet.</p> : null}
      <ul className="divide-y">
        {documents.map((document) => (
          <li className="space-y-2 py-3" key={document.id}>
            <p>
              <a
                className="inline-flex min-h-12 items-center underline underline-offset-2"
                href={`${photos}/${encodeURIComponent(document.file_id)}`}
                rel="noopener"
                target="_blank"
              >
                {DOCUMENT_WORDS[document.kind]}
              </a>
              {document.expiry_date
                ? `, until ${longDay(document.expiry_date)}`
                : ""}
            </p>
            {document.withdrawn_at ? (
              <p className="break-words">
                Withdrawn {when(document.withdrawn_at)}:{" "}
                {document.withdrawn_reason}
              </p>
            ) : null}
            {!document.withdrawn_at &&
            can.has("tenancies.documents.withdraw") ? (
              <Fold title="Withdraw it">
                <KeptForm action={`${api}/withdraw`} className={CARD} comesBack>
                  <input name="document_id" type="hidden" value={document.id} />
                  <Text label="Reason" most={500} name="reason" />
                  <button className={BUTTON} type="submit">
                    Withdraw the document
                  </button>
                </KeptForm>
              </Fold>
            ) : null}
          </li>
        ))}
      </ul>
      {lease.status !== "ended" && can.has("tenancies.documents.attach") ? (
        <AddDocument action={`${api}/document`} photos={photos} />
      ) : null}
    </section>
  );
}

function Item({
  api,
  can,
  item,
  history = false,
}: Readonly<{
  api: string;
  can: Can;
  item: TenancyItemPublic;
  history?: boolean;
}>) {
  const name = `${ITEM_WORDS[item.kind]}${item.number ? ` ${item.number}` : ""}`;
  return (
    <li className="space-y-2 py-3">
      <h3 className="font-semibold break-words">
        {name}, {item.description}
        {(item.quantity ?? 1) > 1 ? ` (${item.quantity})` : ""}
      </h3>
      <p className="break-words">
        {item.issued_to}, since {when(item.issued_at)}
      </p>
      {item.lost_at ? (
        <p className="break-words">
          Lost, recorded {when(item.lost_at)}: {item.lost_reason}
        </p>
      ) : null}
      {item.returned_at ? <p>Returned {when(item.returned_at)}</p> : null}
      {!item.returned_at &&
      (!history || item.lost_at) &&
      can.has("tenancies.items.return") ? (
        <KeptForm action={`${api}/item-back`}>
          <input name="item_id" type="hidden" value={item.id} />
          <button className={LINK} type="submit">
            {item.lost_at ? "It was found and is back" : "It is back"}
            <span className="sr-only">: {name}</span>
          </button>
        </KeptForm>
      ) : null}
      {!history && out(item) && can.has("tenancies.items.lost") ? (
        <Fold title="Record it as lost">
          <KeptForm action={`${api}/item-lost`} className={CARD} comesBack>
            <input name="item_id" type="hidden" value={item.id} />
            <Text label="What happened" most={500} name="reason" />
            <button className={BUTTON} type="submit">
              Record the loss
            </button>
          </KeptForm>
        </Fold>
      ) : null}
    </li>
  );
}

export function Items({
  api,
  can,
  items,
  lease,
  outstanding,
  page,
  people,
}: Readonly<{
  api: string;
  can: Can;
  items: PaginatedResponseTenancyItemPublic;
  lease: TenancyListing;
  outstanding: PaginatedResponseTenancyItemPublic;
  page: string;
  people: string[];
}>) {
  const historyPage = items.page ?? 1;
  const outstandingPage = outstanding.page ?? 1;
  return (
    <section aria-labelledby="items" className="space-y-3">
      <h2 className="text-lg font-semibold" id="items">
        Keys and equipment
      </h2>
      <h3 className="font-semibold">Items still out</h3>
      {outstanding.count === 0 ? <p>Nothing is out.</p> : null}
      <ul className="divide-y">
        {outstanding.data.map((item) => (
          <Item api={api} can={can} item={item} key={item.id} />
        ))}
      </ul>
      <Pages
        address={(next) =>
          `${page}?history=${historyPage}&outstanding=${next}#items`
        }
        count={outstanding.count}
        label="Pages of items still out"
        page={outstandingPage}
        size={outstanding.size ?? 100}
      />
      {running(lease) && can.has("tenancies.items.issue") ? (
        <Fold title="Hand out a key or equipment">
          <KeptForm
            action={`${api}/item`}
            className={CARD}
            comesBack
            once={randomUUID()}
          >
            <Choice
              label="Key or equipment"
              name="kind"
              options={Object.entries(ITEM_WORDS)}
            />
            <Text
              hint="A key needs one. Every copy has its own number."
              label="Number on it"
              most={40}
              name="number"
              optional
            />
            <Text
              label="What it is"
              most={160}
              name="description"
              options={items.data.map(({ description }) => description)}
            />
            <Text label="How many" name="quantity" type="number" value="1" />
            <Text
              hint="Choose a person of the company, or write another name."
              label="Who gets it"
              most={120}
              name="issued_to"
              options={[...people, ...items.data.map((item) => item.issued_to)]}
            />
            <button className={BUTTON} type="submit">
              Hand it out
            </button>
          </KeptForm>
        </Fold>
      ) : null}
      {items.count > 0 ? (
        <>
          <h3 className="font-semibold" id="item-history">
            Handout history
          </h3>
          <ul className="divide-y">
            {items.data.map((item) => (
              <Item api={api} can={can} history item={item} key={item.id} />
            ))}
          </ul>
          <Pages
            address={(next) =>
              `${page}?history=${next}&outstanding=${outstandingPage}#item-history`
            }
            count={items.count}
            label="Pages of handout history"
            page={historyPage}
            size={items.size ?? 100}
          />
        </>
      ) : null}
    </section>
  );
}
