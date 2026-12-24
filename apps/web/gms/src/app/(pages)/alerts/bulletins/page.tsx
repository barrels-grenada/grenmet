import { BULLETIN_CATEGORIES } from "@barrelsgd/gms/products";
import { PageHeader } from "@/components/page-header";
import {
  PublishedProducts,
  WARNINGS_ELSEWHERE,
} from "@/components/pages/published-products";
export const metadata = {
  title: "GMS alerts",
  description:
    "Alerts issued by the Grenada Meteorological Service, by hazard.",
};
export const dynamic = "force-dynamic";
export default function BulletinProductsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        description="Green-level alerts issued by the Grenada Meteorological Service. Yellow, orange and red notices are warnings: see Alerts in effect."
        title="GMS alerts"
      />
      <PublishedProducts
        emptyHeading="No green alert in effect for"
        emptyNote={WARNINGS_ELSEWHERE}
        kinds={
          Object.keys(
            BULLETIN_CATEGORIES
          ) as (keyof typeof BULLETIN_CATEGORIES)[]
        }
      />
    </div>
  );
}
