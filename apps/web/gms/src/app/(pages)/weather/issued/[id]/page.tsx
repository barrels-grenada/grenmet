import { ProductContentView } from "@barrelsgd/gms/components/product-content";
import { productTitle } from "@barrelsgd/gms/products";
import { notFound } from "next/navigation";
import { ClimateFigures } from "@/components/pages/climate-figures";
import { ForecastReading } from "@/components/pages/forecast-reading";
import { ImportedWatch } from "@/components/pages/imported-watch";
import { Provenance } from "@/components/pages/provenance";
import { ReportBar } from "@/components/report/report-bar";
import { ReportBody, reportParts } from "@/components/report/report-body";
import { ReportMasthead } from "@/components/report/report-masthead";
import { stampLabel, wallDateLabel } from "@/lib/clock";
import { fetchPublishedProduct } from "@/lib/products";
import { reportState } from "@/lib/report-state";
import { reportSummary } from "@/lib/report-summary";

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
  const title = [productTitle(kind), date].filter(Boolean).join(", ");
  return {
    title,
    description: `${title}. Issued by the Grenada Meteorological Service: read it online or download the PDF.`,
  };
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
  const now = new Date();
  const state = reportState(product.current, values, now);
  const summary = reportSummary(kind, values);
  const parts = land ? [] : reportParts(product, summary.shown);
  return (
    <article className="space-y-5 sm:space-y-6">
      <ReportMasthead
        kind={kind}
        now={now}
        pdfHref={`/weather/issued/${product.id}/pdf`}
        state={state}
        summary={summary}
        values={values}
      />
      <ReportBar
        parts={parts.map(({ heading, id: part }) => ({ heading, id: part }))}
        state={state}
        title={productTitle(kind)}
      />
      {state === "over" && (
        <p
          className="ui-note text-body text-gm-heading leading-body p-3 font-semibold"
          role="note"
        >
          This product is no longer in force. It is kept for reference; see the
          latest issued products for current information.
        </p>
      )}
      {kind === "marine-forecast" ? (
        <ImportedWatch advisories={values.advisories} />
      ) : null}
      {product.current && land && (
        <Provenance
          kind="forecast"
          showTime={false}
          source="Grenada Meteorological Service forecast"
          status="issued"
          time={values.issuedAt ?? product.publishedAt}
          validTo={values.validTo ?? null}
        />
      )}
      {land ? (
        <>
          <ForecastReading kind={kind} values={values} />
          <details className="border-gm-border space-y-4 border-t">
            <summary className="text-body-base text-gm-heading leading-body-base focus-visible:shadow-gm-focus cursor-pointer py-3 font-semibold">
              Full forecast paper
            </summary>
            {/* A printable paper: stays light in dark mode (gm-paper). */}
            <div className="gm-paper rounded-gm-card">
              <ProductContentView content={product} showTitle={false} />
            </div>
          </details>
        </>
      ) : (
        <ReportBody parts={parts} />
      )}
      {kind === "climate-bulletin" ? (
        <ClimateFigures month={values.month ?? ""} />
      ) : null}
      <footer className="text-body-sm text-gm-text-secondary leading-body-sm border-gm-border space-y-1 border-t pt-4">
        {values.area?.trim() && <p>Area: {values.area}</p>}
        {values.forecaster?.trim() && <p>Forecaster: {values.forecaster}</p>}
        <p>
          Grenada Meteorological Service · Published{" "}
          {stampLabel(product.publishedAt)} · Revision {product.revision}
        </p>
        <a
          className="text-gm-blue-ink flex min-h-11 w-fit items-center underline"
          href="/weather/issued/feed.xml"
        >
          RSS feed of issued products
        </a>
      </footer>
    </article>
  );
}
