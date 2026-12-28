import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import {
  PeopleSearch,
  PeopleSection,
} from "@/components/people/people-section";
import { StaffOnly } from "@/components/staff-only";
import { parsePeopleQuery } from "@/lib/people-form";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "People" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

export default async function PeoplePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/people");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  const params = await searchParams;
  const query = parsePeopleQuery({
    page: one(params.page),
    q: one(params.q),
    status: one(params.status),
  });

  return (
    <>
      <PageHeader
        description="Everyone with an account, across organisations. Reading this list is recorded in the audit log, because it shows GAA and GMS staff details."
        title="People"
      />
      <PeopleSearch query={query} />
      <Suspense
        fallback={
          <p className="text-muted-foreground text-sm">Loading people…</p>
        }
      >
        <PeopleSection accessToken={gate.accessToken} query={query} />
      </Suspense>
    </>
  );
}
