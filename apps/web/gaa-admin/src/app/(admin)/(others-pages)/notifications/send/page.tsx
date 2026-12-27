import {
  hrGetOrganisations,
  noticeTargetsPublicSchema,
  notificationsListNotificationNoticeOptions,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { noticeFailure, noticeSession, SIGN_IN } from "./notice-api";
import { NoticeForm, NoticeHeader } from "./notice-form";

export const metadata: Metadata = { title: "Send a notice" };

async function recipients(org?: string) {
  try {
    const session = await noticeSession();
    if (!session) return { error: SIGN_IN };
    const { client } = session;
    const organisations = await hrGetOrganisations({ client }).unwrap();
    const organisation = organisations.find((item) =>
      org ? item.id === org : organisations.length === 1
    );
    if (!organisation) return { organisations };

    const targets = await notificationsListNotificationNoticeOptions({
      client,
      query: { organisation_id: organisation.id },
    }).unwrap();
    return { organisation, targets: noticeTargetsPublicSchema.parse(targets) };
  } catch (error) {
    return {
      error:
        noticeFailure(error, "load") ??
        "Could not load the list of recipients. Please try again.",
    };
  }
}

export default async function SendNoticePage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string }>;
}) {
  const { org } = await searchParams;
  const result = await recipients(org);
  return (
    <div className="max-w-3xl space-y-4">
      {result.organisation ? (
        <NoticeForm
          key={result.organisation.id}
          organisation={result.organisation}
          targets={result.targets}
        />
      ) : (
        <NoticeHeader />
      )}
      {result.error ? (
        <div className="space-y-2 text-sm" role="alert">
          <p>{result.error}</p>
          <a className="text-info underline" href="/notifications/send">
            Try again
          </a>
        </div>
      ) : null}
      {result.organisations ? (
        <div className="space-y-2 text-sm">
          <p>
            {result.organisations.length
              ? "Choose an organisation."
              : "No organisation found. Ask an administrator for access."}
          </p>
          {/* A full load: only a new path asks who is signed in now, `?org=` does not. */}
          {result.organisations.map((item) => (
            <a
              className="text-info block w-fit wrap-anywhere underline"
              href={`/notifications/send?org=${encodeURIComponent(item.id)}`}
              key={item.id}
            >
              {item.name}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
