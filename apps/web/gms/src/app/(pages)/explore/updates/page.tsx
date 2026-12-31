import { GmsNews } from "@/components/gms-news";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "From the Desk",
  description:
    "Short posts from the forecast desk of the Grenada Meteorological Service: what we issued and why.",
};
export default function UpdatesPage() {
  return <GmsNews />;
}
