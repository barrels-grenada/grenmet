import { notFound, redirect } from "next/navigation";
import { LINK } from "@/components/controls";
import { PrintButton } from "@/components/purchase/print-button";
import type { OrderProps } from "@/components/purchase/shared";
import { Lines } from "@/components/purchase/shared";
import { Facts } from "@/components/purchase/shared-facts";
import { OpsApiError } from "@/lib/api";
import { loadPurchase } from "@/lib/purchase/data";
import { orderNumber, termsOf } from "@/lib/purchase/words";
import { when } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export default async function PurchasePrintPage({ params }: OrderProps) {
  const { org, id } = await params;
  const back = `/${encodeURIComponent(org)}/purchase-orders/${encodeURIComponent(id)}`;
  const path = `${back}/print`;
  const { accessToken } = await requireSession(path);
  const result = await loadPurchase(accessToken, org, async (api) => {
    const order = await api.order(id);
    if (order.status !== "approved" || !order.can_print)
      throw new OpsApiError(404);
    const printed = await api.print(id);
    // Whoever may not read assets prints the order without that line.
    const asset = await api.asset(printed.asset_id).catch((error) => {
      if (error instanceof OpsApiError && [403, 404].includes(error.status))
        return null;
      throw error;
    });
    return { printed, asset };
  });
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(path)}`);
  if (result.kind === "no-access" || result.kind === "not-found") notFound();
  if (result.kind !== "ok")
    return (
      <main className="p-6 print:hidden">
        <p role="alert">Could not read the approved order. Try again.</p>
        <a className={LINK} href={back}>
          Back to order
        </a>
      </main>
    );
  const { printed: order, asset } = result.data;
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6 sm:p-10 print:p-0">
      <nav
        aria-label="Print actions"
        className="flex flex-wrap gap-2 print:hidden"
      >
        <a className={LINK} href={back}>
          Back to order
        </a>
        <PrintButton />
      </nav>
      <article className="purchase-paper space-y-6 rounded-md border p-5 sm:p-8 print:rounded-none print:border-0 print:p-0">
        <header className="space-y-2 border-b pb-5">
          <p>{result.organisationName}</p>
          <h1 className="text-2xl font-semibold">
            Purchase order {orderNumber(order)}
          </h1>
          <p>
            Approved{" "}
            <time dateTime={order.approved_at}>{when(order.approved_at)}</time>{" "}
            (Grenada time)
          </p>
        </header>
        <Facts
          rows={[
            ...termsOf(order),
            ...(asset
              ? [{ label: "Asset", text: asset.name || asset.code }]
              : []),
          ]}
        />
        <Lines lines={order.lines} />
      </article>
    </main>
  );
}
