import { isAuthApiError } from "@barrelsgd/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import {
  SubscriberFilter,
  SubscribersSection,
} from "@/components/mailing-lists/mailing-list-sections";
import { PageHeader } from "@/components/page-header";
import { StaffOnly } from "@/components/staff-only";
import { parseListKey, parseSubscriberQuery } from "@/lib/mailing-list-form";
import { getMailingList } from "@/lib/mailing-lists-api";
import { unreadable } from "@/lib/roles-errors";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Mailing list" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

export default async function MailingListPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/mailing-lists");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  const listKey = parseListKey((await params).key);
  if (!listKey) notFound();
  const raw = await searchParams;
  const query = parseSubscriberQuery({
    page: one(raw.page),
    status: one(raw.status),
  });

  let list: Awaited<ReturnType<typeof getMailingList>>;
  try {
    list = await getMailingList(gate.accessToken, listKey);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 404) notFound();
    return (
      <p className="text-destructive text-sm" role="alert">
        {unreadable(error, "admin-mailing-lists")}
      </p>
    );
  }

  return (
    <>
      <p className="text-sm">
        <Link className="underline" href="/mailing-lists">
          All mailing lists
        </Link>
      </p>
      <PageHeader
        description={`${list.confirmed} confirmed, ${list.pending} waiting for confirmation, ${list.unsubscribed} unsubscribed. Unsubscribed people show no address. Reading this list is recorded in the audit log.`}
        title={list.name}
      />
      <SubscriberFilter listKey={listKey} query={query} />
      <Suspense
        fallback={
          <p className="text-muted-foreground text-sm">Loading sign-ups…</p>
        }
      >
        <SubscribersSection
          accessToken={gate.accessToken}
          listKey={listKey}
          query={query}
        />
      </Suspense>
    </>
  );
}
