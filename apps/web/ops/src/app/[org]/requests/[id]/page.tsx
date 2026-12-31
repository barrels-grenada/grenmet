import type { Metadata } from "next";
import { LINK, ReportFrame } from "@/components/report-frame";
import { RequestForms } from "@/components/requests/request-forms";
import {
  FoundItems,
  History,
  SentIn,
} from "@/components/requests/request-parts";
import { when } from "@/lib/report-format";
import { REQUEST_CONFLICT, TAKEN_NOT_STARTED } from "@/lib/requests/change";
import { loadRequest } from "@/lib/requests/load";
import { KINDS, STATES } from "@/lib/requests/words";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

// No kind and no name: a browser title stays in the history of the computer.
export const metadata: Metadata = { title: "Request" };

/** For a plain post, whose notice carries no sentence of its own. */
const WORDS = {
  "request-change": {
    conflict: REQUEST_CONFLICT,
    "not-found": "This request was not found.",
    partial: TAKEN_NOT_STARTED,
  },
};

export default async function RequestPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const session = await requireSession(`/${org}/requests/${id}`);
  return (
    <ReportFrame
      load={(token) => loadRequest(token, org, id)}
      module="public requests"
      org={org}
      path={`/${org}/requests/${id}`}
      title="request"
      what="The requests"
      words={WORDS}
    >
      {({ choices, request }) => (
        <>
          <a className={LINK} href={`/${encodeURIComponent(org)}/requests`}>
            All requests
          </a>
          <header className="space-y-1">
            <h1 className="text-2xl font-semibold">{KINDS[request.kind]}</h1>
            <p>
              <span className="font-medium">{STATES[request.state]}</span> since{" "}
              {when(request.state_changed_at)}
            </p>
            <p className="text-muted-foreground">
              {request.reference}, received {when(request.created_at)}
            </p>
            <p className="wrap-anywhere">
              {request.assignee_user_id
                ? `Assigned to ${request.assignee_name ?? "a colleague without a name"}`
                : "Not assigned to a person"}
              {request.team ? `, team ${request.team}` : ""}
            </p>
          </header>
          <SentIn request={request} />
          <FoundItems
            base={`/${encodeURIComponent(org)}/requests`}
            request={request}
          />
          <RequestForms
            api={`/api/org/${encodeURIComponent(org)}/requests/${encodeURIComponent(id)}/change`}
            choices={choices}
            me={session.userId}
            request={request}
          />
          <History lines={request.history} />
        </>
      )}
    </ReportFrame>
  );
}
