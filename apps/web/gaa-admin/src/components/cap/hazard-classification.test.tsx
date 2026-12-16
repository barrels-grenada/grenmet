import type { EventIconCatalogue } from "@barrelsgd/gms/components/event-icon";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EventIconsProvider } from "@/components/cap/event-icons";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { HazardClassification } from "@/components/cap/hazard-classification";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";

const ICON = "svg[viewBox='0 0 48 48']";

const ICONS: EventIconCatalogue = {
  credit: "Source: OCHA",
  credit_url: "https://brand.unocha.org/d/xEPytAUjC3sH/icons",
  enabled: true,
  items: [
    {
      event: "flash flood warning",
      icon: {
        shapes: [{ attributes: { d: "M0 0h4v4z" }, tag: "path" }],
        view_box: "0 0 48 48",
      },
    },
  ],
};

function picker(event: string, icons: EventIconCatalogue | null) {
  return render(
    <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
      <EventIconsProvider catalogue={icons}>
        <HazardClassification
          categories={[]}
          event={event}
          onCategoriesChange={() => undefined}
          onEventChange={() => undefined}
        />
      </EventIconsProvider>
    </GmsCatalogueProvider>
  );
}

describe("warning desk event picker icon", () => {
  it("shows the OCHA icon for the chosen event, hidden from assistive technology, with the credit", () => {
    const { container } = picker("Flash Flood Warning", ICONS);
    expect(container.querySelector(ICON)).toHaveAttribute(
      "aria-hidden",
      "true"
    );
    expect(screen.getByRole("link", { name: "Source: OCHA" })).toBeVisible();
    // The field keeps its own accessible name; the icon adds none.
    expect(screen.getByRole("combobox", { name: "Event" })).toHaveValue(
      "Flash Flood Warning"
    );
  });

  it("shows no icon and no credit while the flag is off", () => {
    const { container } = picker("Flash Flood Warning", null);
    expect(container.querySelector(ICON)).toBeNull();
    expect(screen.queryByRole("link", { name: "Source: OCHA" })).toBeNull();
  });

  it("shows nothing before an event is entered", () => {
    const { container } = picker("", ICONS);
    expect(container.querySelector(ICON)).toBeNull();
    expect(screen.queryByRole("link", { name: "Source: OCHA" })).toBeNull();
  });
});
