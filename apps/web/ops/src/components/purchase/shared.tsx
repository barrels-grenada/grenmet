import type { PurchaseLinePublic } from "@barrelsgd/api-client";
import { LINK, ReportFrame } from "@/components/report-frame";
import type { PurchaseReader } from "@/lib/purchase/data";
import { loadPurchase } from "@/lib/purchase/data";
import { money } from "@/lib/purchase/inputs";
import { PurchaseClient } from "./purchase-client";

export type Search = Record<string, string | string[] | undefined>;
export interface PageProps {
  params: Promise<{ org: string }>;
  searchParams: Promise<Search>;
}
export type OrderProps = PageProps & {
  params: Promise<{ org: string; id: string }>;
};

export function PurchaseFrame<T>({
  org,
  path,
  title,
  read,
  children,
}: {
  org: string;
  path: string;
  title: string;
  read: (api: PurchaseReader) => Promise<T>;
  children: (data: T) => React.ReactNode;
}) {
  const base = `/${encodeURIComponent(org)}/purchase-orders`;
  return (
    <ReportFrame
      load={(token) => loadPurchase(token, org, read)}
      org={org}
      part="purchase orders"
      path={path}
      title={title}
      what={title}
    >
      {(data) => (
        <PurchaseClient>
          {path === base ? null : (
            <div className="print:hidden">
              <a className={LINK} href={base}>
                Purchase orders
              </a>
            </div>
          )}
          <h1 className="text-2xl font-semibold print:hidden">{title}</h1>
          {children(data)}
        </PurchaseClient>
      )}
    </ReportFrame>
  );
}

export function Lines({ lines }: { lines: PurchaseLinePublic[] }) {
  return (
    <ul className="divide-y border-y">
      {lines.map((line) => (
        <li
          className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-3 wrap-anywhere"
          key={line.source_line_id}
        >
          <span>
            {line.item} · {line.quantity} {line.unit}
          </span>
          <span className="font-medium tabular-nums">
            {line.currency} {money(line.amount_minor)}
          </span>
        </li>
      ))}
    </ul>
  );
}
