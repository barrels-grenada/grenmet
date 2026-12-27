import type { Metadata } from "next";
import { WideContent } from "@/components/layout/wide-content";
import { DataExport } from "@/components/wxproducts/data-export";
import { ERegister } from "@/components/wxproducts/eregister";
import { switchedOn } from "@/lib/switched-on";

export const metadata: Metadata = {
  title: "Weather Electronic Register (Hourly)",
  description:
    "Meteorological observations register for Maurice Bishop International Airport — station 78958.",
};

export default async function HourlyPage() {
  const on = await switchedOn(["eregister-keeps-typed"]);
  return (
    <WideContent className="space-y-5">
      <ERegister keepsTyped={on.has("eregister-keeps-typed")} />
      <DataExport kind="register" />
    </WideContent>
  );
}
