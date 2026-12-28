import type { Metadata } from "next";
import { LINK, ReportFrame } from "@/components/report-frame";
import { ItemForms } from "@/components/requests/item-forms";
import { Facts } from "@/components/requests/request-parts";
import { longDay, when } from "@/lib/report-format";
import { ITEM_CONFLICT, loadItem } from "@/lib/requests/found";
import { senderRequestId } from "@/lib/requests/found-inputs";
import { foundItemsReturnTo } from "@/lib/requests/pages";
import { CATEGORIES, ITEM_STATES } from "@/lib/requests/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Found item" };

/** For a plain post, whose notice carries no sentence of its own. */
const WORDS = {
  "item-change": {
    conflict: ITEM_CONFLICT,
    "not-found": "This item or request was not found.",
  },
};

export default async function FoundItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; id: string }>;
  searchParams: Promise<{ request?: string }>;
}) {
  const { org, id } = await params;
  const { request: asked } = await searchParams;
  const request = senderRequestId.safeParse(asked).data;
  const base = `/${encodeURIComponent(org)}/requests`;
  const path = `${base}/found-items/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadItem(token, org, id)}
      module="public requests"
      org={org}
      path={path}
      returnTo={foundItemsReturnTo(path, request)}
      title="found item"
      what="The found items"
      words={WORDS}
    >
      {(item) => {
        const facts = [
          { label: "Reference", text: item.reference },
          {
            label: "Description",
            text: item.description ?? "Removed after the item left",
          },
          { label: "Found on", text: longDay(item.found_on) },
          { label: "Where it was found", text: item.place_found },
          { label: "Airport", text: item.airport },
          { label: "Where it is kept", text: item.storage_place },
          { label: "Collected by", text: item.handed_over_to },
          { label: "What was done with it", text: item.disposal_note },
          {
            label: "Left on",
            text: item.released_at ? when(item.released_at) : null,
          },
        ].flatMap(({ label, text }) => (text ? [{ label, text }] : []));
        return (
          <>
            <div className="flex flex-wrap gap-2">
              <a className={LINK} href={`${base}/found-items`}>
                All found items
              </a>
              {request ? (
                <a
                  className={LINK}
                  href={`${base}/${encodeURIComponent(request)}`}
                >
                  Back to the request
                </a>
              ) : null}
            </div>
            <header>
              <h1 className="text-2xl font-semibold">
                {CATEGORIES[item.category]}
              </h1>
              <p className="font-medium">{ITEM_STATES[item.state]}</p>
              {item.request_id ? (
                <a
                  className="inline-flex min-h-11 items-center underline underline-offset-2"
                  href={`${base}/${encodeURIComponent(item.request_id)}`}
                >
                  Open the request it belongs to
                </a>
              ) : null}
            </header>
            <Facts facts={facts} />
            <ItemForms
              api={`/api/org/${encodeURIComponent(org)}/requests/found-items/${encodeURIComponent(id)}/change${request ? `?request=${request}` : ""}`}
              item={item}
              request={request}
            />
          </>
        );
      }}
    </ReportFrame>
  );
}
