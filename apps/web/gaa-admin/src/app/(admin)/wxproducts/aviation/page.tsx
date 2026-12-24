import { AviationDraft } from "@/components/wxproducts/aviation-draft";
import { WeatherReference } from "@/components/wxproducts/weather-reference";
export const metadata = { title: "TAF / METAR Composer" };

/** `?kind=TAF` (the TAF page's link) opens the composer on a TAF. */
export default async function AviationPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string | string[] }>;
}) {
  const { kind } = await searchParams;
  return (
    <div className="space-y-6">
      <AviationDraft initialKind={kind === "TAF" ? "TAF" : "METAR"} />
      <WeatherReference />
    </div>
  );
}
