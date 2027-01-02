import type {
  JoinRequestPublic,
  MyJoinRequestPublic,
} from "@barrelsgd/api-client";
import {
  answerJoinRequestAction,
  withdrawJoinRequestAction,
} from "@/app/organisations/join-actions";
import { textLinkClass } from "@/components/form-styles";
import { PageAccountField } from "@/components/page-account";
import { SmallPendingButton } from "@/components/pending-button";
import {
  SettingsRow,
  SettingsSection,
  StatusBadge,
} from "@/components/settings-rows";
import { formatDate } from "@/lib/format-date";

/** What the person asked, in their own words: found or not is never said. */
export function MyJoinRequests({
  requests,
}: {
  readonly requests: readonly MyJoinRequestPublic[];
}) {
  if (requests.length === 0) return null;
  return (
    <SettingsSection title="You asked to join">
      {requests.map((request) => {
        const waiting = request.status === "pending";
        return (
          <SettingsRow
            action={
              waiting ? (
                <form action={withdrawJoinRequestAction}>
                  <PageAccountField />
                  <input name="request" type="hidden" value={request.id} />
                  <SmallPendingButton pendingLabel="Cancelling…">
                    Cancel{" "}
                    <span className="sr-only">
                      the request to {request.typed_name}
                    </span>
                  </SmallPendingButton>
                </form>
              ) : null
            }
            description={`${request.app_label ? `For ${request.app_label}. ` : ""}Asked ${formatDate(request.created_at)}`}
            key={request.id}
            title={request.typed_name}
          >
            <StatusBadge tone={waiting ? "neutral" : "off"}>
              {waiting ? "Waiting for an answer" : "Not accepted"}
            </StatusBadge>
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

/** The app the person was refused, and what still has to be done for it. */
function AskedApp({ request }: { readonly request: JoinRequestPublic }) {
  const { already_member, app_label, staff_setup_note, staff_setup_url } =
    request;
  if (!app_label) return null;
  if (!staff_setup_note) {
    return (
      <p className="text-muted-foreground text-sm">
        {already_member
          ? `Already a member, and asks for ${app_label}. Switch it on for them first, then choose Done.`
          : `Could not open ${app_label}. Accept makes them a member; you still switch the app on for them.`}
      </p>
    );
  }
  return (
    <div className="text-muted-foreground text-sm">
      <p>
        {already_member
          ? `Already a member, and asks for ${app_label}. ${staff_setup_note} Do that first, then choose Done.`
          : `Could not open ${app_label}. Accept only makes them a member. ${staff_setup_note}`}
      </p>
      {staff_setup_url ? (
        <a className={textLinkClass} href={staff_setup_url}>
          Set it up in GMS Admin
        </a>
      ) : null}
    </div>
  );
}

/** The open requests to one organisation, for its owners and admins. */
export function JoinRequestsTo({
  organisation,
  requests,
}: {
  readonly organisation: { readonly id: string; readonly name: string };
  readonly requests: readonly JoinRequestPublic[];
}) {
  if (requests.length === 0) return null;
  return (
    <SettingsSection title={`Asking to join ${organisation.name}`}>
      <p className="text-muted-foreground py-4 text-sm">
        Accept makes a person a member. Every member sees what your
        organisation&apos;s apps share with all members: the customer list and
        private notes in Bookings, the contact book in Contacts and the activity
        in Rewards. You give any other access separately.
      </p>
      {requests.map((request) => {
        const who = request.full_name || request.email;
        return (
          <SettingsRow
            action={
              <form
                action={answerJoinRequestAction}
                className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto"
              >
                <PageAccountField />
                <input name="request" type="hidden" value={request.id} />
                <input
                  name="organisation"
                  type="hidden"
                  value={organisation.id}
                />
                <SmallPendingButton
                  name="answer"
                  pendingLabel="Saving…"
                  value="decline"
                >
                  Decline <span className="sr-only">{who}</span>
                </SmallPendingButton>
                <SmallPendingButton
                  main
                  name="answer"
                  pendingLabel="Saving…"
                  value="accept"
                >
                  {request.already_member ? "Done" : "Accept"}{" "}
                  <span className="sr-only">{who}</span>
                </SmallPendingButton>
              </form>
            }
            description={
              <>
                <span className="break-words">{request.email}</span>
                <span className="block">
                  Asked {formatDate(request.created_at)}
                </span>
              </>
            }
            key={request.id}
            title={who}
          >
            <AskedApp request={request} />
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}
