import {
  hrGetOrganisations,
  noticeTargetsPublicSchema,
  notificationsListNotificationNoticeOptions,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { noticeClient, noticeFailure, SIGN_IN } from "./notice-api";
import { NoticeForm } from "./notice-form";

export const metadata: Metadata = { title: "Send a notice" };

async function recipients(org?: string) {
  try {
    const client = await noticeClient();
    if (!client) return { error: SIGN_IN };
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
    return { error: noticeFailure(error, "load") };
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
      <PageHeader
        actions={
          <Link className="text-info text-sm underline" href="/notifications">
            Back to notifications
          </Link>
        }
        description="You can send up to 10 notices an hour. Drafts are lost when you leave."
        title="Send a notice"
      />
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
          {result.organisations.map((item) => (
            <Link
              className="text-info block w-fit wrap-anywhere underline"
              href={`/notifications/send?org=${encodeURIComponent(item.id)}`}
              key={item.id}
              prefetch={false}
            >
              {item.name}
            </Link>
          ))}
        </div>
      ) : null}
      {result.organisation ? (
        <NoticeForm
          key={result.organisation.id}
          organisation={result.organisation}
          targets={result.targets}
        />
      ) : null}
    </div>
  );
}
