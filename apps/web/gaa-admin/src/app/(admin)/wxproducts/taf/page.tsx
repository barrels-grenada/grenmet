import { TafDesk } from "@/components/aviationmet/taf-desk";
import { switchedOn } from "@/lib/switched-on";

export const metadata = { title: "TAF" };

export default async function TafPage() {
  const on = await switchedOn(["met-taf-code-rules"]);
  return <TafDesk issueTimeSetting={on.has("met-taf-code-rules")} />;
}
