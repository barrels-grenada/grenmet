import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { USUAL_SETTING } from "@/lib/shift/duties";
import { shiftHours } from "@/lib/shift/shift-status";
import { switchedOn } from "@/lib/switched-on";
import { Panel, PanelUnavailable } from "../../_components/panel";
import {
  loadShiftCatalogue,
  mayChangeSettings,
  readShiftSettings,
} from "../../_components/shift-loaders";
import { DutiesForm, DutiesTable } from "./duties-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "What each shift owes",
  description: "The forecasts of each Met Office shift and when they are due.",
};

export default async function ShiftDutiesPage() {
  if (!(await switchedOn(["met-shift-page"])).has("met-shift-page")) notFound();
  const [settings, mayChange, catalogue] = await Promise.all([
    readShiftSettings(),
    mayChangeSettings(),
    loadShiftCatalogue(),
  ]);
  const saved = settings.ok ? settings.data.shiftDuties : null;
  const duties = saved ?? USUAL_SETTING;
  const { complete, hours } = shiftHours(catalogue.ok ? catalogue.data : []);
  return (
    <div className="space-y-6">
      <PageHeader
        description="The forecasts of each shift and when they are due. Times are Grenada time."
        title="What each shift owes"
      />
      {settings.ok ? (
        <Panel
          description="The home page, the shift handover and the list of next issues follow this. The overdue notices and the issue times printed on the forecasts do not: they keep their own times."
          title="Forecasts"
        >
          {mayChange ? (
            <DutiesForm
              duties={duties}
              hours={hours}
              hoursKnown={complete}
              usual={saved === null}
            />
          ) : (
            <DutiesTable duties={duties} />
          )}
        </Panel>
      ) : (
        <PanelUnavailable message={settings.message} />
      )}
      <p className="text-muted-foreground text-sm">
        Observations are owed every hour, and TAFs follow the issue time chosen
        on the TAF page. The hours of the shifts come from the roster. A change
        also counts for the shift at work and the one before it.
      </p>
    </div>
  );
}
