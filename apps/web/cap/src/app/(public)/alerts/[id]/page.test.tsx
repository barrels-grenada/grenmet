import type {
  CapAlertPublicView,
  CapEventIconsPublic,
} from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAlert } from "@/lib/cap-api";
import { fetchEventIcons } from "@/lib/event-icons";
import AlertPage from "./page";

const OTHER_AREA_TIMES =
  /South · warning valid from .*18 Oct, 12:00 · expected from .*18 Oct, 14:00/u;

vi.mock("@/lib/cap-api", () => ({ fetchAlert: vi.fn() }));
vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
}));

const CREDIT = /CC BY 3\.0 IGO/u;
const ORANGE_STRIP = /Orange · Be prepared · High wind/u;
const ENDED = /Ended/u;
const WAS_ORANGE = /Was Orange · Be prepared/u;
const NO_LONGER = /no longer in force/u;
const CANCELS = /^This message cancels an earlier alert/u;
const ADVICE_FROM = /^What to do from .*18 Oct.*12:00/u;
const NEWER = /the newer warning/u;

function alert(
  top: Record<string, unknown> = {},
  info: Record<string, unknown> = {}
): CapAlertPublicView {
  return {
    identifier: "w1",
    lifecycle_state: "PUBLISHED",
    msg_type: "Alert",
    sent: "2026-10-18T12:00:00Z",
    status: "Actual",
    updated_at: "2026-10-18T12:00:00Z",
    info: [
      {
        areas: [{ area_desc: "Grenada" }],
        certainty: "Likely",
        description: "Strong wind",
        event: "High wind",
        expires: "2099-10-18T20:00:00Z",
        headline: "High wind warning",
        language: "en",
        severity: "Severe",
        urgency: "Expected",
        ...info,
      },
    ],
    ...top,
  } as unknown as CapAlertPublicView;
}

function ok(data: CapAlertPublicView) {
  return { data, fetchedAt: new Date(), status: "ok" as const };
}

async function renderPage(id = "w1") {
  render(await AlertPage({ params: Promise.resolve({ id }) }));
}

beforeEach(() => {
  vi.mocked(fetchAlert).mockReset();
  vi.mocked(fetchEventIcons).mockReset();
  vi.mocked(fetchEventIcons).mockResolvedValue(null);
});

describe("alert page", () => {
  it("shows the event icon and its credit when event terms are on", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(ok(alert()));
    vi.mocked(fetchEventIcons).mockResolvedValue({
      credit: "Source: OCHA",
      credit_url: "https://example.org/credit",
      enabled: true,
      items: [
        {
          code: "OET-042",
          event: "high wind",
          icon: {
            shapes: [{ attributes: { d: "M1 1" }, tag: "path" }],
            view_box: "0 0 48 48",
          },
          term: "wind",
        },
      ],
    } as unknown as CapEventIconsPublic);
    const { container } = render(
      await AlertPage({ params: Promise.resolve({ id: "w1" }) })
    );
    expect(container.querySelector("svg[aria-hidden] path")).not.toBeNull();
    expect(screen.getByText(CREDIT)).toBeVisible();
  });

  it("shows no icon and no credit while event terms are off", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(ok(alert()));
    await renderPage();
    expect(screen.queryByText(CREDIT)).toBeNull();
  });

  it("opens an active warning with the issued colour and no Ended strip", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(ok(alert()));
    await renderPage();
    expect(screen.getByText(ORANGE_STRIP)).toBeVisible();
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it("offers a share button on an active warning", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(ok(alert()));
    await renderPage();
    expect(
      screen.getByRole("button", { name: "Share this alert" })
    ).toBeVisible();
  });

  it("opens an expired warning with a grey Ended strip and the colour as a tag", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(alert({}, { expires: "2026-10-18T13:00:00Z" }))
    );
    await renderPage();
    expect(screen.getByText(ENDED)).toHaveTextContent("Ended ·");
    expect(screen.getByText(WAS_ORANGE)).toBeVisible();
    expect(screen.getByText(NO_LONGER)).toBeVisible();
  });

  it("never gives the instructions of an ended warning as advice for now", async () => {
    const words = { instruction: "Leave the beach now." };
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(alert({ lifecycle_state: "CANCELLED" }, words))
    );
    await renderPage();
    expect(
      screen.getByRole("heading", { name: "What the warning said to do" })
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "What was expected" })
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "What to do" })).toBeNull();
  });

  it.each([
    ["a warning in effect", {}],
    ["the own text of a Cancel message", { msg_type: "Cancel" }],
  ])("gives %s as advice for now", async (_name, top) => {
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(alert(top, { instruction: "Keep away from the river bank." }))
    );
    await renderPage();
    expect(screen.getByRole("heading", { name: "What to do" })).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "What is happening" })
    ).toBeVisible();
  });

  it("gives the reason of a Cancel message and opens the alert that it ended", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(
        alert({
          msg_type: "Cancel",
          note: " The wind has dropped. ",
          references: [
            { identifier: "replaced before", sequence: 1 },
            { identifier: "w 0", sequence: 0 },
          ],
        })
      )
    );
    await renderPage();
    expect(screen.getByText(CANCELS)).toHaveTextContent(
      "This message cancels an earlier alert. Reason: The wind has dropped. See the cancelled alert"
    );
    expect(
      screen.getByRole("link", { name: "See the cancelled alert" })
    ).toHaveAttribute("href", "/alerts/w%200");
    expect(screen.queryByText(NO_LONGER)).toBeNull();
  });

  it("keeps the note of a warning out of the reason why it ended", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(alert({ lifecycle_state: "CANCELLED", note: "For the CAP file" }))
    );
    await renderPage();
    expect(screen.getByText(NO_LONGER)).not.toHaveTextContent("Reason");
    expect(
      screen.queryByRole("link", { name: "See the cancelled alert" })
    ).toBeNull();
  });

  it("never keeps the advice of a Cancel message whose text is over", async () => {
    const said = {
      expires: "2026-10-18T13:00:00Z",
      instruction: "Boats can return until 1 pm.",
    };
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(alert({ msg_type: "Cancel" }, said))
    );
    await renderPage();
    expect(
      screen.getByRole("heading", { name: "What the message said to do" })
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "What to do" })).toBeNull();
  });

  it("shows every other area with its own level, times and advice", async () => {
    const [part] = alert().info ?? [];
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(
        alert({
          info: [
            { ...part, id: "north", severity: "Moderate" },
            {
              ...part,
              areas: [{ area_desc: "South" }],
              effective: "2099-10-18T16:00:00Z",
              headline: "Violent wind in the South",
              id: "south",
              instruction: "Leave the shore by noon.",
              severity: "Extreme",
            },
          ],
        })
      )
    );
    await renderPage();
    expect(
      screen.getByRole("link", { name: "Other areas have their own level" })
    ).toHaveAttribute("href", "#other-areas");
    const others = screen.getByRole("region", { name: "Other areas" });
    expect(others).toHaveTextContent("Red · Take action now");
    expect(others).toHaveTextContent("Violent wind in the South");
    expect(others).toHaveTextContent("South · from");
    expect(others).toHaveTextContent("What to do: Leave the shore by noon.");
  });

  it("shows when the warning takes effect and when the hazard is expected in each area", async () => {
    const [part] = alert().info ?? [];
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(
        alert({
          info: [
            {
              ...part,
              id: "north",
              onset: "2026-10-18T16:00:00Z",
            },
            {
              ...part,
              areas: [{ area_desc: "South" }],
              effective: "2099-10-18T16:00:00Z",
              id: "south",
              onset: "2099-10-18T18:00:00Z",
            },
          ],
        })
      )
    );

    await renderPage();

    expect(
      screen.getByText("Warning valid from").nextElementSibling
    ).toHaveTextContent("Sun 18 Oct, 08:00");
    expect(
      screen.getByText("Expected from").nextElementSibling
    ).toHaveTextContent("Sun 18 Oct, 12:00");
    const others = screen.getByRole("region", { name: "Other areas" });
    expect(others).toHaveTextContent(OTHER_AREA_TIMES);
  });

  it("shows one effective time when the hazard begins at the same instant", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(
        alert(
          {},
          {
            effective: "2026-10-18T12:00:00Z",
            onset: "2026-10-18T08:00:00-04:00",
          }
        )
      )
    );
    await renderPage();
    expect(screen.getByText("Effective").nextElementSibling).toHaveTextContent(
      "Sun 18 Oct, 08:00"
    );
    expect(screen.queryByText("Expected from")).toBeNull();
  });

  it("says all clear for another area that is safe again, never its colour", async () => {
    const [part] = alert().info ?? [];
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(
        alert({
          info: [
            { ...part, id: "north", severity: "Moderate" },
            {
              ...part,
              headline: "Safe again",
              id: "south",
              response_types: ["AllClear"],
              severity: "Extreme",
            },
          ],
        })
      )
    );
    await renderPage();
    const others = screen.getByRole("region", { name: "Other areas" });
    expect(others).toHaveTextContent("All clear");
    expect(others).not.toHaveTextContent("Take action now");
    expect(others).toHaveTextContent("Safe again");
  });

  it("says from when the advice of a Cancel message counts", async () => {
    const later = {
      effective: "2099-10-18T16:00:00Z",
      instruction: "Boats can go out again.",
    };
    vi.mocked(fetchAlert).mockResolvedValue(
      ok(alert({ msg_type: "Cancel" }, later))
    );
    await renderPage();
    expect(screen.getByRole("heading", { name: ADVICE_FROM })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "What to do" })).toBeNull();
  });

  it("shows no section for other areas when there are none", async () => {
    vi.mocked(fetchAlert).mockResolvedValue(ok(alert()));
    await renderPage();
    expect(screen.queryByText("Other areas")).toBeNull();
  });

  it("treats a replaced warning as ended even before it expires", async () => {
    vi.mocked(fetchAlert).mockImplementation((identifier) =>
      Promise.resolve(
        identifier === "w2"
          ? ok(alert({ identifier: "w2", sent: "2026-10-18T15:00:00Z" }))
          : ok(alert({ replaced_by_identifier: "w2" }))
      )
    );
    await renderPage();
    expect(screen.getByText(ENDED)).toHaveTextContent("Ended ·");
    expect(screen.getByText(NEWER)).toHaveAttribute("href", "/alerts/w2");
    expect(screen.getByText(WAS_ORANGE)).toBeVisible();
  });
});
