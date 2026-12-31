import { News } from "@/components/news";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Latest reports",
  description:
    "The reports and bulletins of the Grenada Meteorological Service, explained in plain words.",
};
/** Write-ups of issued reports; each links to its report in FastAPI. */
export default function ReportsPage() {
  return (
    <News
      collection="report-notes"
      description="Our reports and bulletins, explained."
      noun="report write-ups"
      title="Latest reports"
    />
  );
}
