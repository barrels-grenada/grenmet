import { PageHeader } from "@/components/page-header";
import { PublishedProducts } from "@/components/pages/published-products";
export const metadata = {
  title: "Marine forecast",
  description:
    "Grenada's official marine forecast: wind, seas, swell and advice for boats, issued every day.",
};
export const dynamic = "force-dynamic";
export default function MarineForecastPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        description="The daily Marine Forecast (05:00 to 05:00) and current marine bulletins from the Grenada Meteorological Service."
        title="Marine forecast"
      />
      <PublishedProducts
        emptyNotice="No marine forecast or marine bulletin has been published yet. Check back after the next issue."
        kinds={["marine-forecast", "marine"]}
      />
    </div>
  );
}
