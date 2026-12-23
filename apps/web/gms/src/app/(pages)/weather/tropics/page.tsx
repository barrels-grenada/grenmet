import { PageHeader } from "@/components/page-header";
import { PublishedProducts } from "@/components/pages/published-products";
export const metadata = { title: "Tropical Weather Outlook" };
export const dynamic = "force-dynamic";
export default function TropicalWeatherOutlookPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        description="Tropical systems that could affect us in the next seven days."
        title="Tropical Weather Outlook"
      />
      <PublishedProducts kinds={["outlook"]} />
    </div>
  );
}
