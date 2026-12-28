import type { Metadata } from "next";
import { Suspense } from "react";
import { NoticeBanner } from "@/components/invoice-panels";
import { SectionLoading, TestModeBanner } from "@/components/payment-panels";
import {
  BalancesSection,
  LedgerSection,
  PayoutSection,
  ReconciliationSection,
} from "@/components/payments-sections";
import { StaffOnly } from "@/components/staff-only";
import { StepUpPrompt } from "@/components/step-up-prompt";
import {
  parseLedgerKind,
  parseOrganisationFilter,
  parsePage,
  parsePeriod,
  paymentNoticeFor,
} from "@/lib/payment-form";
import { readPayoutDraft } from "@/lib/payout-draft";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Payments" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.trim() || undefined;
}

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/payments");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;

  const params = await searchParams;
  const ledgerOrganisation = parseOrganisationFilter(
    one(params.ledger_organisation_id)
  );
  const kind = parseLedgerKind(one(params.kind));
  const page = parsePage(one(params.page));
  const from = one(params.from);
  const to = one(params.to);
  const reconOrganisation = parseOrganisationFilter(
    one(params.recon_organisation_id)
  );
  const period = parsePeriod(from, to);
  // The payout under review lives in a short-lived server-side draft, never in
  // the address (#2368); `?payout=review` only says to show it.
  const reviewing = one(params.payout) === "review";
  const proposal = reviewing ? await readPayoutDraft() : undefined;
  const notice =
    one(params.notice) ??
    (reviewing && !proposal ? "payout-draft-expired" : undefined);

  return (
    <>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Payments</h1>
        <p className="text-muted-foreground">
          What each organisation is owed, the append-only ledger, period
          reconciliation and payouts.
        </p>
      </div>
      <TestModeBanner />
      <NoticeBanner notice={paymentNoticeFor(notice)} />
      <Suspense
        fallback={
          <SectionLoading id="balances-heading" title="Balances owed" />
        }
      >
        <BalancesSection accessToken={gate.accessToken} />
      </Suspense>
      {/* A step-up refusal returns to #payout-step-up: the form sits above the payout heading. */}
      <div className="scroll-mt-4" id="payout-step-up">
        <StepUpPrompt code={one(params.notice)} />
      </div>
      <Suspense
        fallback={
          <SectionLoading id="payout-heading" title="Record a payout" />
        }
      >
        <PayoutSection accessToken={gate.accessToken} proposal={proposal} />
      </Suspense>
      <Suspense
        fallback={<SectionLoading id="ledger-heading" title="Ledger" />}
      >
        <LedgerSection
          accessToken={gate.accessToken}
          kind={kind}
          organisationId={ledgerOrganisation}
          page={page}
        />
      </Suspense>
      <Suspense
        fallback={
          <SectionLoading id="reconciliation-heading" title="Reconciliation" />
        }
      >
        <ReconciliationSection
          accessToken={gate.accessToken}
          organisationId={reconOrganisation}
          period={period.ok ? period.value : undefined}
          requested={Boolean(from || to)}
        />
      </Suspense>
    </>
  );
}
