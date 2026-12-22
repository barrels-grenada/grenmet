import { ProductContentView } from "@barrelsgd/gms/components/product-content";
import { productTitle } from "@barrelsgd/gms/products";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { ClimateFigures } from "@/components/pages/climate-figures";
import { ForecastReading } from "@/components/pages/forecast-reading";
import { ImportedWatch } from "@/components/pages/imported-watch";
import { Provenance } from "@/components/pages/provenance";
import { stampLabel, wallClockLabel, wallDateLabel } from "@/lib/clock";
import { fetchPublishedProduct } from "@/lib/products";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  const result = await fetchPublishedProduct(id).catch(() => null);
  if (result?.status !== "ok") return { title: "Issued product" };
  const { kind, values } = result.product;
  const date = wallDateLabel(values.issuedAt ?? "", "title");
  return { title: [productTitle(kind), date].filter(Boolean).join(", ") };
}

function issueDescription(issuedAt?: string, validTo?: string) {
  const sameYear = issuedAt?.slice(0, 4) === validTo?.slice(0, 4);
  return [
    issuedAt?.trim() && `Issued ${wallClockLabel(issuedAt, "full")}`,
    validTo?.trim() &&
      `Valid until ${wallClockLabel(validTo, sameYear ? "withinYear" : "full")}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export default async function IssuedProductPage({ params }: Props) {
  const { id } = await params;
  const result = await fetchPublishedProduct(id);
  if (result.status === "unavailable")
    return (
      <p className="text-body-base leading-body-base py-6" role="status">
        This product cannot be retrieved right now. Please check with GMS for
        the latest information.
      </p>
    );
  if (result.status === "not-found") notFound();
  const { product } = result;
  const { kind, values } = product;
  const land = kind === "morning" || kind === "midday" || kind === "evening";
  const paper = (
    <>
      <p className="text-body-sm text-gm-text-secondary leading-body-sm">
        Grenada Meteorological Service · Published{" "}
        {stampLabel(product.publishedAt)} · Revision {product.revision}
      </p>
      {/* A printable paper: stays light in dark mode (gm-paper). */}
      <div className="gm-paper rounded-gm-card">
        <ProductContentView content={product} showTitle={false} />
      </div>
    </>
  );
  return (
    <div className="space-y-6">
      <PageHeader
        description={issueDescription(values.issuedAt, values.validTo)}
        title={productTitle(kind)}
      />
      {!product.current && (
        <p
          className="rounded-gm-card border-gm-border bg-gm-surface text-body text-gm-heading leading-body border p-3 font-semibold"
          role="note"
        >
          This product is no longer in force. It is kept for reference; see the
          latest issued products for current information.
        </p>
      )}
      <p className="text-body-sm leading-body-sm flex flex-wrap gap-x-4 gap-y-1">
        {/* Plain anchors: route handlers, not pages (typed routes). */}
        <a
          className="text-gm-blue-ink font-semibold underline"
          href={`/weather/issued/${product.id}/pdf`}
        >
          Download PDF
        </a>
        <a
          className="text-gm-blue-ink underline"
          href="/weather/issued/feed.xml"
        >
          RSS feed of issued products
        </a>
      </p>
      {product.current && land && (
        <Provenance
          kind="forecast"
          showTime={false}
          source="Grenada Meteorological Service forecast"
          status="verified"
          time={values.issuedAt ?? product.publishedAt}
          validTo={values.validTo ?? null}
        />
      )}
      {land ? (
        <>
          <ForecastReading kind={kind} values={values} />
          <details className="border-gm-border space-y-4 border-t">
            <summary className="text-body-base text-gm-heading leading-body-base focus-visible:shadow-gm-focus cursor-pointer py-3 font-semibold">
              Every detail of this issue
            </summary>
            {paper}
          </details>
        </>
      ) : (
        paper
      )}
      {kind === "marine-forecast" ? (
        <ImportedWatch advisories={values.advisories} />
      ) : null}
      {kind === "climate-bulletin" ? (
        <ClimateFigures month={values.month ?? ""} />
      ) : null}
    </div>
  );
}
