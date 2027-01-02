import type { PurchaseDetail } from "@barrelsgd/api-client";
import { LINK } from "@/components/controls";
import type { PurchaseReader } from "@/lib/purchase/data";
import { money } from "@/lib/purchase/inputs";
import {
  decisionLabels,
  nameOf,
  orderNumber,
  statuses,
  termsOf,
} from "@/lib/purchase/words";
import { when } from "@/lib/report-format";
import { PurchaseActionForm, Reason } from "./action-form";
import type { OrderProps } from "./shared";
import { Lines, PurchaseFrame } from "./shared";
import { Facts } from "./shared-facts";

const ACTIONS = [
  ["approve", "Approve", false],
  ["return", "Return for changes", true],
  ["reject", "Reject", true],
  ["submit", "Submit for approval", false],
  ["withdraw", "Withdraw", false],
] as const;

interface LinkFact {
  href?: string;
  label: string;
  text: string;
}

async function linkedFacts(
  api: Pick<PurchaseReader, "asset" | "requisition">,
  order: PurchaseDetail,
  org: string,
  path: string
): Promise<[LinkFact, LinkFact]> {
  const [asset, requisition] = await Promise.allSettled([
    api.asset(order.asset_id),
    api.requisition(order.requisition_id),
  ]);
  return [
    asset.status === "fulfilled"
      ? {
          label: "Asset",
          text: asset.value.name || asset.value.code,
          href: `/${encodeURIComponent(org)}/assets/${encodeURIComponent(asset.value.id)}`,
        }
      : { label: "Asset", text: "Linked asset" },
    requisition.status === "fulfilled"
      ? {
          label: "Requisition",
          text: requisition.value.reference,
          href: `${path}/requisition`,
        }
      : { label: "Requisition", text: "Linked requisition" },
  ];
}

function Decisions({
  order,
  asset,
}: {
  order: PurchaseDetail;
  asset: LinkFact;
}) {
  if (!order.rounds.length) return <p>No rounds submitted.</p>;
  return [...order.rounds].reverse().map((round) => (
    <details
      className="rounded-md border px-4 pb-2"
      key={round.round}
      open={round.round === order.round}
    >
      <summary className="min-h-11 cursor-pointer py-3 font-medium">
        Round {round.round} · {when(round.submitted_at)}
      </summary>
      <div className="grid gap-4 py-3">
        <Facts
          rows={[
            ...termsOf(round.content),
            round.content.asset_id === order.asset_id
              ? asset
              : { label: "Asset", text: "Linked asset" },
          ]}
        />
        <Lines lines={round.content.lines} />
        <ol className="divide-y">
          {round.levels
            .map((level, index) => ({ level, step: index + 1 }))
            .map(({ level, step }) => (
              <li className="space-y-2 py-3 wrap-anywhere" key={step}>
                <p className="font-medium">
                  Step {step} · {level.name}
                </p>
                <p>
                  {level.minimum_minor === 0
                    ? "All amounts"
                    : `From ${round.content.currency} ${money(level.minimum_minor)}`}
                </p>
                <p>
                  Signers ·{" "}
                  {level.signers.map((id) => nameOf(order, id)).join(", ")}
                </p>
                {level.backups?.length ? (
                  <p>
                    Backups ·{" "}
                    {level.backups.map((id) => nameOf(order, id)).join(", ")}
                  </p>
                ) : null}
                {(round.decisions ?? [])
                  .filter((decision) => decision.step === step)
                  .map((decision) => (
                    <div
                      className="border-s-2 ps-3"
                      key={`${decision.actor_id}-${decision.decided_at}`}
                    >
                      <p>
                        {decisionLabels[decision.action]} by{" "}
                        {nameOf(order, decision.actor_id)}
                      </p>
                      <time dateTime={decision.decided_at}>
                        {when(decision.decided_at)}
                      </time>
                      {decision.reason ? (
                        <p className="whitespace-pre-wrap">{decision.reason}</p>
                      ) : null}
                    </div>
                  ))}
              </li>
            ))}
        </ol>
      </div>
    </details>
  ));
}

export async function OrderDetail({ params }: OrderProps) {
  const { org, id } = await params;
  const path = `/${encodeURIComponent(org)}/purchase-orders/${encodeURIComponent(id)}`;
  return (
    <PurchaseFrame
      org={org}
      path={path}
      read={async (api) => {
        const order = await api.order(id);
        return { order, links: await linkedFacts(api, order, org, path) };
      }}
      title="Purchase order"
    >
      {({ order, links }) => (
        <>
          <section className="space-y-4 rounded-md border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-semibold">{orderNumber(order)}</h2>
              <span className="rounded-md border px-3 py-1 text-sm font-medium">
                {statuses[order.status]}
              </span>
            </div>
            <Facts rows={[...termsOf(order), ...links]} />
            <Lines lines={order.lines} />
            {order.step === null ? null : (
              <p className="wrap-anywhere">
                Round {order.round}, step {order.step}.{" "}
                {order.eligible.length
                  ? `Waiting for ${order.eligible.map(({ id: actor }) => nameOf(order, actor)).join(", ")}.`
                  : "No one can sign this step."}
              </p>
            )}
            {order.remedy || order.blocked ? (
              <p className="border-warning rounded-md border p-3" role="status">
                <strong>Blocked.</strong>{" "}
                {order.remedy ?? "Could not read how to unblock this order."}
              </p>
            ) : null}
          </section>
          <div className="flex flex-wrap gap-2">
            {order.can_edit ? (
              <a className={LINK} href={`${path}/edit`}>
                Edit order
              </a>
            ) : null}
            {order.can_print && order.status === "approved" ? (
              <a className={LINK} href={`${path}/print`}>
                Print approved order
              </a>
            ) : null}
          </div>
          {ACTIONS.filter(([action]) => order[`can_${action}`]).map(
            ([action, label, reason]) => (
              <details className="rounded-md border px-4" key={action}>
                <summary className="min-h-11 cursor-pointer py-3 font-medium">
                  {label}
                </summary>
                <div className="space-y-3 pb-4">
                  <p className="font-medium wrap-anywhere">
                    {order.supplier} · {order.currency}{" "}
                    {money(order.total_minor)}
                    {order.step === null
                      ? ""
                      : ` · Round ${order.round}, step ${order.step}`}
                  </p>
                  <PurchaseActionForm
                    action={`/api/org${path}/${action}`}
                    back={path}
                    label={label}
                    once={crypto.randomUUID()}
                  >
                    <input name="version" type="hidden" value={order.version} />
                    <input name="round" type="hidden" value={order.round} />
                    <input name="step" type="hidden" value={order.step ?? ""} />
                    {reason ? <Reason /> : null}
                  </PurchaseActionForm>
                </div>
              </details>
            )
          )}
          <section aria-label="Approval history" className="space-y-3">
            <h2 className="text-lg font-semibold">Approval history</h2>
            <Decisions asset={links[0]} order={order} />
          </section>
        </>
      )}
    </PurchaseFrame>
  );
}
