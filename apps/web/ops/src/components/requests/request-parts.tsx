import type {
  RequestHistoryEntry,
  SenderRequestDetail,
} from "@barrelsgd/api-client";
import { LINK } from "@/components/report-frame";
import { when } from "@/lib/report-format";
import type { Answer } from "@/lib/requests/words";
import { ACTIONS, answersOf, mailWords } from "@/lib/requests/words";

export function Facts({ facts }: { facts: Answer[] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(10rem,auto)_1fr]">
      {facts.map(({ label, text }) => (
        <div className="contents" key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words whitespace-pre-wrap">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Who wrote and what they filled in, or that it was removed. */
export function SentIn({ request }: { request: SenderRequestDetail }) {
  if (request.contact_removed_at) {
    return (
      <p>
        The sender&apos;s contact details and answers were removed on{" "}
        {when(request.contact_removed_at)}.
      </p>
    );
  }
  const sender = [
    { label: "Name", text: request.sender_name },
    { label: "Email", text: request.sender_email },
    { label: "Phone", text: request.sender_phone ?? "Not given" },
    { label: "Airport", text: request.airport },
  ].filter((fact): fact is Answer => Boolean(fact.text));
  return (
    <>
      <section aria-labelledby="sent" className="space-y-3 border-t pt-4">
        <h2 className="text-lg font-semibold" id="sent">
          What was sent
        </h2>
        {request.details ? <Facts facts={answersOf(request.details)} /> : null}
      </section>
      <section aria-labelledby="sender" className="space-y-3 border-t pt-4">
        <h2 className="text-lg font-semibold" id="sender">
          Sender
        </h2>
        <Facts facts={sender} />
      </section>
    </>
  );
}

function Step({ line }: { line: RequestHistoryEntry }) {
  const mail = mailWords(line);
  const by = line.actor_user_id
    ? `, by ${line.actor_name ?? "a colleague without a name"}`
    : "";
  return (
    <li className="space-y-1 py-3">
      <p>
        <span className="font-medium">{ACTIONS[line.action]}</span>
        <span className="text-muted-foreground text-sm">
          {" "}
          {when(line.created_at)}
          {by}
        </span>
      </p>
      {line.text ? (
        <p className="break-words whitespace-pre-wrap">{line.text}</p>
      ) : null}
      {mail ? (
        <p
          className={
            line.mail === "not_sent"
              ? "text-sm font-semibold"
              : "text-muted-foreground text-sm"
          }
        >
          {mail}
        </p>
      ) : null}
    </li>
  );
}

export function History({ lines }: { lines: RequestHistoryEntry[] }) {
  return (
    <section aria-labelledby="history" className="border-t pt-4">
      <h2 className="text-lg font-semibold" id="history">
        History
      </h2>
      <ol className="divide-y">
        {lines.map((line, index) => (
          <Step key={`${line.created_at} ${index.toString()}`} line={line} />
        ))}
      </ol>
    </section>
  );
}

/** The items matched to a lost property request, and the way to look for one. */
export function FoundItems({
  base,
  request,
}: {
  base: string;
  request: SenderRequestDetail;
}) {
  const { can_open_found_items: opens, details, id, steps } = request;
  const matched = request.found_item_ids;
  const collected = new Set(request.collected_item_ids);
  const outstanding = matched.filter((item) => !collected.has(item)).length;
  const lost = details?.kind === "lost_property" ? details : null;
  const looks = steps.includes("match") && lost !== null;
  if (matched.length === 0 && !looks) return null;
  const search = new URLSearchParams({
    ...(lost ? { category: lost.category, from: lost.lost_on } : {}),
    request: id,
  });
  return (
    <section aria-labelledby="found" className="space-y-3 border-t pt-4">
      <h2 className="text-lg font-semibold" id="found">
        Found items
      </h2>
      {matched.length > 0 && !opens ? (
        <div className="space-y-1">
          {collected.size > 0 ? (
            <p>
              {collected.size === 1
                ? "One item has been collected."
                : `${collected.size} items have been collected.`}
            </p>
          ) : null}
          {outstanding > 0 ? (
            <p>
              {outstanding === 1
                ? "One item is matched to this request."
                : `${outstanding} items are matched to this request.`}
            </p>
          ) : null}
          <p>Your role cannot open found items.</p>
        </div>
      ) : null}
      {(opens ? matched : []).map((item, index) => (
        <a
          className={LINK}
          href={`${base}/found-items/${encodeURIComponent(item)}?request=${encodeURIComponent(id)}`}
          key={item}
        >
          {collected.has(item) ? "Collected item" : "Matched item"}{" "}
          {matched.length > 1 ? index + 1 : ""}
        </a>
      ))}
      {looks ? (
        <a className={LINK} href={`${base}/found-items?${search}`}>
          Look for it in the found items
        </a>
      ) : null}
    </section>
  );
}
