import type { PurchaseDetail } from "@barrelsgd/api-client";
import { budgetCurrencySchema } from "@barrelsgd/api-client";
import { FIELD } from "@/components/controls";
import { Pager } from "@/components/guarding/pager";
import {
  pageNumber,
  SaveForm,
  TextField,
} from "@/components/maintenance/parts";
import { VersionedSave } from "@/components/maintenance/versioned-save";
import { OpsApiError } from "@/lib/api";
import type { PurchaseReader } from "@/lib/purchase/data";
import { money } from "@/lib/purchase/inputs";
import { UNKNOWN_DRAFT, UNKNOWN_ORDER } from "@/lib/purchase/pages";
import type { OrderProps, PageProps, Search } from "./shared";
import { PurchaseFrame } from "./shared";

function choices(pages: Search) {
  return {
    assetPage: pageNumber(
      typeof pages.assetPage === "string" ? pages.assetPage : undefined
    ),
    sourcePage: pageNumber(
      typeof pages.sourcePage === "string" ? pages.sourcePage : undefined
    ),
  };
}

async function sources(
  api: PurchaseReader,
  pages: ReturnType<typeof choices>,
  order?: PurchaseDetail
) {
  const [assets, requisitions, asset] = await Promise.all([
    api.assets(pages.assetPage),
    order ? null : api.requisitions(pages.sourcePage),
    order ? api.asset(order.asset_id).catch(() => null) : null,
  ]);
  return { assets, requisitions, asset };
}

function DraftFields({
  order,
  lists,
}: {
  order?: PurchaseDetail;
  lists: Awaited<ReturnType<typeof sources>>;
}) {
  const line = order?.lines[0];
  const currentAsset = lists.asset;
  return (
    <>
      {order && line ? (
        <>
          <p className="wrap-anywhere">Requisition · {line.item}</p>
          <input
            name="source"
            type="hidden"
            value={`${order.requisition_id}:${line.source_line_id}`}
          />
        </>
      ) : (
        <label className="block">
          Approved requisition
          <select className={FIELD} defaultValue="" name="source" required>
            <option value="">Choose a requisition</option>
            {lists.requisitions?.data.flatMap((req) => {
              const first = req.lines[0];
              return req.status === "APPROVED" &&
                first &&
                req.lines.length === 1 &&
                first.approved_quantity &&
                !first.delivered_quantity
                ? [
                    <option key={req.id} value={`${req.id}:${first.id}`}>
                      {req.reference} · {first.item_name}
                    </option>,
                  ]
                : [];
            })}
          </select>
        </label>
      )}
      <div>
        <label htmlFor="purchase-asset">Asset</label>
        <select
          className={FIELD}
          defaultValue={order?.asset_id ?? ""}
          id="purchase-asset"
          name="asset_id"
          required
        >
          <option value="">Choose an asset</option>
          {currentAsset?.in_service &&
          !lists.assets.data.some(({ id }) => id === currentAsset.id) ? (
            <option value={currentAsset.id}>
              {currentAsset.name} ({currentAsset.code})
            </option>
          ) : null}
          {lists.assets.data
            .filter((row) => row.in_service)
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.name} ({row.code})
              </option>
            ))}
        </select>
      </div>
      <TextField
        label="Supplier"
        maxLength={200}
        name="supplier"
        value={order?.supplier}
      />
      <TextField
        label="Budget reference"
        maxLength={200}
        name="budget_reference"
        value={order?.budget_reference}
      />
      <label className="block">
        Budget year
        <input
          className={FIELD}
          defaultValue={order?.budget_year}
          max={2200}
          min={2000}
          name="budget_year"
          required
          type="number"
        />
      </label>
      <div>
        <label htmlFor="purchase-currency">Currency</label>
        <select
          className={FIELD}
          defaultValue={order?.currency ?? ""}
          id="purchase-currency"
          name="currency"
          required
        >
          <option value="">Choose a currency</option>
          {budgetCurrencySchema.options.map((code) => (
            <option key={code}>{code}</option>
          ))}
        </select>
      </div>
      <label className="block">
        Total including all charges
        <input
          className={FIELD}
          defaultValue={order ? money(order.total_minor) : undefined}
          inputMode="decimal"
          maxLength={22}
          name="amount"
          required
        />
      </label>
    </>
  );
}

function ChoicePages({
  path,
  pages,
  lists,
}: {
  path: string;
  pages: ReturnType<typeof choices>;
  lists: Awaited<ReturnType<typeof sources>>;
}) {
  return (
    <>
      <Pager
        count={lists.assets.count}
        href={`${path}?sourcePage=${pages.sourcePage}`}
        page={pages.assetPage}
        param="assetPage"
        words={["Previous asset choices", "Next asset choices"]}
      />
      {lists.requisitions ? (
        <Pager
          count={lists.requisitions.count}
          href={`${path}?assetPage=${pages.assetPage}`}
          page={pages.sourcePage}
          param="sourcePage"
          words={["Previous requisitions", "Next requisitions"]}
        />
      ) : null}
    </>
  );
}

export async function NewOrder({ params, searchParams }: PageProps) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const base = `/${encodeURIComponent(org)}/purchase-orders`;
  const path = `${base}/new`;
  const pages = choices(asked);
  return (
    <PurchaseFrame
      org={org}
      path={path}
      read={async (api) => {
        if (!(await api.list()).can_create) throw new OpsApiError(403);
        return sources(api, pages);
      }}
      title="New purchase order"
    >
      {(lists) => (
        <>
          <SaveForm
            action={`/api/org${path}/save`}
            back={base}
            label="Save draft"
            once={crypto.randomUUID()}
            uncertain={UNKNOWN_DRAFT}
          >
            <DraftFields lists={lists} />
          </SaveForm>
          <ChoicePages lists={lists} pages={pages} path={path} />
        </>
      )}
    </PurchaseFrame>
  );
}

export async function EditOrder({ params, searchParams }: OrderProps) {
  const [{ org, id }, asked] = await Promise.all([params, searchParams]);
  const base = `/${encodeURIComponent(org)}/purchase-orders/${encodeURIComponent(id)}`;
  const path = `${base}/edit`;
  const pages = choices(asked);
  return (
    <PurchaseFrame
      org={org}
      path={path}
      read={async (api) => {
        const order = await api.order(id);
        if (!order.can_edit) throw new OpsApiError(403);
        return { order, lists: await sources(api, pages, order) };
      }}
      title="Edit purchase order"
    >
      {({ order, lists }) => (
        <>
          <VersionedSave
            action={`/api/org${base}/save`}
            back={base}
            label="Save changes"
            once={crypto.randomUUID()}
            uncertain={UNKNOWN_ORDER}
            version={order.version}
          >
            <DraftFields lists={lists} order={order} />
          </VersionedSave>
          <ChoicePages lists={lists} pages={pages} path={path} />
        </>
      )}
    </PurchaseFrame>
  );
}
