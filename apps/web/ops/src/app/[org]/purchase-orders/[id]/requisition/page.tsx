import { LINK } from "@/components/controls";
import type { OrderProps } from "@/components/purchase/shared";
import { PurchaseFrame } from "@/components/purchase/shared";

export default async function LinkedRequisition({ params }: OrderProps) {
  const { org, id } = await params;
  const order = `/${encodeURIComponent(org)}/purchase-orders/${encodeURIComponent(id)}`;
  return (
    <PurchaseFrame
      org={org}
      path={`${order}/requisition`}
      read={async (api) =>
        api.requisition((await api.order(id)).requisition_id)
      }
      title="Linked requisition"
    >
      {(requisition) => (
        <section className="space-y-4">
          <a className={LINK} href={order}>
            Back to purchase order
          </a>
          <h2 className="text-xl font-semibold">{requisition.reference}</h2>
          <p>
            Status · {requisition.status.replaceAll("_", " ").toLowerCase()}
          </p>
          <ul className="divide-y border-y">
            {requisition.lines.map((line) => (
              <li className="py-3 wrap-anywhere" key={line.id}>
                {line.item_name} ·{" "}
                {line.approved_quantity ?? line.requested_quantity} {line.unit}
              </li>
            ))}
          </ul>
        </section>
      )}
    </PurchaseFrame>
  );
}
