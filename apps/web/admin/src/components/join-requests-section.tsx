import type { JoinRequestAdminPublic } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import Link from "next/link";
import { answerJoinRequestAction } from "@/app/(console)/organisations/join-request-actions";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { listJoinRequests } from "@/lib/api";
import { reportError } from "@/lib/report-error";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Grenada",
});

/**
 * Open requests to join. The organisation's own administrators answer theirs in the
 * account app; this is where Barrels answers for an organisation without one, and
 * sees names that matched nothing. Nothing is drawn when nobody is waiting.
 */
export async function JoinRequestsSection({
  accessToken,
  isSuperuser,
}: {
  accessToken: string;
  isSuperuser: boolean;
}) {
  let requests: JoinRequestAdminPublic[];
  try {
    requests = await listJoinRequests(accessToken);
  } catch (error) {
    // The organisation list below explains a refusal; anything else is said here.
    if (isAuthApiError(error) && error.status === 403) return null;
    reportError(error, "admin-join-requests");
    return (
      <p className="text-muted-foreground text-sm" role="alert">
        Requests to join could not be loaded. Try again in a moment.
      </p>
    );
  }
  if (requests.length === 0) return null;
  return (
    <section aria-labelledby="join-requests-heading" className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold" id="join-requests-heading">
          Requests to join ({requests.length})
        </h2>
        <p className="text-muted-foreground text-sm">
          An organisation&apos;s own administrators can answer too. Accepting
          makes a member, who sees what the organisation&apos;s apps share with
          every member, such as the customer list in Bookings. Other access is
          given separately.
        </p>
      </div>
      <ul className="divide-y rounded-md border">
        {requests.map((request) => (
          <JoinRequestRow
            canAnswer={isSuperuser}
            key={request.id}
            request={request}
          />
        ))}
      </ul>
    </section>
  );
}

/** What was asked for: the organisation, or the words that matched none. */
function AskedFor({
  linked,
  request,
}: {
  linked: boolean;
  request: JoinRequestAdminPublic;
}) {
  const { organisation } = request;
  if (!organisation) {
    return `Typed “${request.typed_name}”, which matches no verified organisation, or more than one`;
  }
  const href = `/organisations/${encodeURIComponent(organisation.id)}` as Route;
  return (
    <>
      Asks to join{" "}
      {linked ? (
        <Link className="underline underline-offset-4" href={href}>
          {organisation.name}
        </Link>
      ) : (
        organisation.name
      )}
    </>
  );
}

function JoinRequestRow({
  canAnswer,
  request,
}: {
  canAnswer: boolean;
  request: JoinRequestAdminPublic;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="min-w-0 space-y-1 text-sm">
        <p className="text-base font-medium break-words">
          {request.full_name || request.email}
        </p>
        <p className="text-muted-foreground break-all">{request.email}</p>
        <p className="break-words">
          <AskedFor linked={canAnswer} request={request} />
        </p>
        <p className="text-muted-foreground">
          {request.app_label ? `For ${request.app_label}. ` : ""}
          {request.already_member ? "Already a member. " : ""}
          Asked {WHEN.format(new Date(request.created_at))}
        </p>
        {request.organisation && request.staff_setup_note ? (
          <p>
            Accepting does not open {request.app_label}.{" "}
            {request.staff_setup_note}{" "}
            {request.staff_setup_url ? (
              <a
                className="underline underline-offset-4"
                href={request.staff_setup_url}
              >
                Set it up in GMS Admin
              </a>
            ) : null}
          </p>
        ) : null}
      </div>
      {canAnswer ? <Answers request={request} /> : null}
    </li>
  );
}

function Answers({ request }: { request: JoinRequestAdminPublic }) {
  const { organisation } = request;
  const who = request.full_name || request.email;
  return (
    <div className="flex flex-wrap gap-2">
      <ConfirmActionDialog
        action={answerJoinRequestAction}
        cancelLabel="Not now"
        confirmLabel="Decline"
        description={`${who} gets an email that the request was not accepted. It names no organisation.`}
        fields={{ request_id: request.id, answer: "decline" }}
        title={`Decline ${who}?`}
        triggerAriaLabel={`Decline ${who}`}
        triggerLabel="Decline"
      />
      {organisation ? (
        <AcceptAnswer
          organisation={organisation.name}
          request={request}
          who={who}
        />
      ) : null}
    </div>
  );
}

function AcceptAnswer({
  organisation,
  request,
  who,
}: {
  organisation: string;
  request: JoinRequestAdminPublic;
  who: string;
}) {
  const label = request.already_member ? "Done" : "Accept";
  const stillClosed = request.staff_setup_note
    ? ` This does not open ${request.app_label}: that is set up separately.`
    : "";
  return (
    <ConfirmActionDialog
      action={answerJoinRequestAction}
      cancelLabel="Not now"
      confirmLabel={label}
      description={
        request.already_member
          ? `Closes the request. Give ${who} access to ${request.app_label ?? "the app"} first; this does not do it.`
          : `${who} becomes a member of ${organisation} and sees what every member sees. Check first that this address belongs to a person who works there.${stillClosed}`
      }
      destructive={false}
      fields={{ request_id: request.id, answer: "accept" }}
      title={
        request.already_member
          ? `Close the request from ${who}?`
          : `Accept ${who}?`
      }
      triggerAriaLabel={`${label} ${who}`}
      triggerLabel={label}
    />
  );
}
