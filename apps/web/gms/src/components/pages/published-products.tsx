import type { ProductKind } from "@barrelsgd/gms/products";
import { isForecastKind, productTitle } from "@barrelsgd/gms/products";
import Link from "next/link";
import type { ReactNode } from "react";
import { FreshnessNotice } from "@/components/freshness-notice";
import { ImportedWatch } from "@/components/pages/imported-watch";
import { PageSection } from "@/components/pages/page-section";
import { wallClockLabel } from "@/lib/clock";
import { validityNote } from "@/lib/freshness";
import { fetchPublishedProducts } from "@/lib/products";

/** Says when a listed product is no longer in effect (`validityNote`). */
function ValidityNotice({
  kind,
  now,
  validTo,
}: {
  kind: ProductKind;
  now: Date;
  validTo: string | undefined;
}) {
  const note = validityNote(validTo, now, {
    forecast: isForecastKind(kind),
    kinds: [kind],
  });
  return note ? <FreshnessNotice message={note} /> : null;
}

/** For a list that is no list of warnings: an empty one must never read as an all-clear. */
export const WARNINGS_ELSEWHERE = (
  <>
    Yellow, orange and red warnings are not in this list. See{" "}
    <Link className="text-gm-blue-ink underline" href="/alerts">
      all alerts and warnings in effect
    </Link>
    .
  </>
);

export async function PublishedProducts({
  emptyHeading,
  emptyNote,
  emptyNotice,
  kinds,
}: {
  kinds: ProductKind[];
  /** Group all empty categories under this heading after the current issues. */
  emptyHeading?: string;
  /** Follows those categories: where to look for what this list does not hold. */
  emptyNote?: ReactNode;
  /** One message for the whole list when none of its categories has a product. */
  emptyNotice?: string;
}) {
  const now = new Date();
  const result = await fetchPublishedProducts(
    kinds.length === 1 ? kinds[0] : undefined
  );
  if (result.status === "unavailable")
    return (
      <p
        className="rounded-gm-card border-gm-border text-body-base leading-body-base border p-4"
        role="status"
      >
        Published product information cannot be retrieved right now. Check with
        the Grenada Meteorological Service for the latest information.
      </p>
    );
  const products = result.products.filter((product) =>
    kinds.includes(product.kind)
  );
  if (emptyNotice && products.length === 0) {
    return (
      <p
        className="rounded-gm-card border-gm-border text-body-base leading-body-base border p-4"
        role="status"
      >
        {emptyNotice}
      </p>
    );
  }
  const groups = kinds.map((kind) => ({
    kind,
    issues: products.filter((product) => product.kind === kind),
  }));
  const emptyTitles = groups
    .filter(({ issues }) => issues.length === 0)
    .map(({ kind }) => productTitle(kind));
  return (
    <div className="space-y-4 lg:space-y-6">
      {groups.map(({ kind, issues }) => {
        if (emptyHeading && issues.length === 0) return null;
        return (
          <section className="space-y-2 lg:space-y-3" key={kind}>
            <h2 className="font-gm-heading text-gm-heading text-heading-md leading-heading-md font-bold">
              {productTitle(kind)}
            </h2>
            {issues.length ? (
              <ul className="space-y-2 lg:space-y-3">
                {issues.map((product) => (
                  <li
                    className="rounded-gm-card border-gm-border bg-background text-body leading-body flex flex-col gap-1 border p-3.5 lg:p-5"
                    key={product.id}
                  >
                    <Link
                      className="text-body-base text-gm-heading leading-body-base hover:text-gm-blue-ink font-bold underline underline-offset-4"
                      href={`/weather/issued/${product.id}`}
                    >
                      {productTitle(kind)} ·{" "}
                      {wallClockLabel(product.values.issuedAt ?? "")}
                    </Link>
                    <p>{product.values.area}</p>
                    <p className="text-body-sm text-gm-text-secondary leading-body-sm">
                      Valid until {wallClockLabel(product.values.validTo ?? "")}{" "}
                      AST
                    </p>
                    <ValidityNotice
                      kind={kind}
                      now={now}
                      validTo={product.values.validTo}
                    />
                    {product.kind === "marine-forecast" ? (
                      <ImportedWatch advisories={product.values.advisories} />
                    ) : null}
                    {product.values.notice ? (
                      <p>
                        {product.values.notice} · {product.values.level}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-body-base text-gm-text-secondary leading-body-base">
                No current published product is available in this category.
              </p>
            )}
          </section>
        );
      })}
      {emptyHeading && emptyTitles.length > 0 && (
        <PageSection heading={emptyHeading}>
          <p className="text-body-base text-gm-text-secondary leading-body-base">
            {new Intl.ListFormat("en-GB").format(emptyTitles)}.
          </p>
          {emptyNote ? (
            <p className="text-body-base leading-body-base mt-3">{emptyNote}</p>
          ) : null}
        </PageSection>
      )}
    </div>
  );
}
