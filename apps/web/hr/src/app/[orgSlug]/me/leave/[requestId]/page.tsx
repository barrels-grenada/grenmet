import type { LeaveRequestPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { DeleteDraftForm } from "@/components/form-parts";
import { leaveFormBody } from "@/components/leave-form-body";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyLeaveRequests } from "@/lib/hr-my-leave";
import { canChangeLeave } from "@/lib/leave-request-state";

export const metadata: Metadata = { title: "Change leave request" };

export const dynamic = "force-dynamic";

interface ChangeLeaveProps {
  params: Promise<{ orgSlug: string; requestId: string }>;
}

/**
 * Change one's own leave request that was returned, or never sent, and send it, at
 * `/<orgSlug>/me/leave/<requestId>`. The request comes from the person's own list, so
 * nobody else's can be opened.
 */
export default async function ChangeLeavePage({ params }: ChangeLeaveProps) {
  const { orgSlug, requestId } = await params;
  const gate = await openMyScreen(orgSlug, `me/leave/${requestId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyLeaveRequests(accessToken, organisation.id);
  const request = load.ok
    ? load.list.data.find((item) => item.id === requestId)
    : undefined;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Change leave request"
      >
        <BackLink href={`/${organisation.slug}/me/leave`}>
          Back to my leave
        </BackLink>
      </MyScreenHeader>
      {request && canChangeLeave(request) ? (
        <>
          <Returned request={request} />
          {
            await leaveFormBody({
              load: await loadMyEmployment(accessToken, organisation.id),
              orgSlug: organisation.slug,
              request,
              session: { accessToken, userId: gate.account },
            })
          }
          {request.status === "DRAFT" ? (
            <DeleteDraftForm
              formId={request.id}
              kind="leave"
              orgSlug={organisation.slug}
            />
          ) : null}
        </>
      ) : (
        <NotHere failed={!load.ok && load.reason === "unavailable"} />
      )}
    </OrganisationPage>
  );
}

function Returned({ request }: { request: LeaveRequestPublic }) {
  return (
    <p className="max-w-md text-sm wrap-anywhere">
      {request.status === "RETURNED"
        ? `This request came back to you${
            request.returned_reason ? `: ${request.returned_reason}` : "."
          }`
        : "This request was saved but never sent."}
    </p>
  );
}

function NotHere({ failed }: { failed: boolean }) {
  return failed ? (
    <p className="text-muted-foreground" role="alert">
      We could not load this request just now. Refresh the page to try again.
    </p>
  ) : (
    <p className="text-muted-foreground">
      This request cannot be changed. It may have been sent already.
    </p>
  );
}
