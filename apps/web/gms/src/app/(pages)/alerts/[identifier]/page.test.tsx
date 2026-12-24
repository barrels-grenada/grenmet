import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPublicAlert } from "@/lib/cap";
import { fetchEventIcons } from "@/lib/event-icons";
import WarningPage from "./page";

vi.mock("@/lib/cap", async () => ({
  ...(await vi.importActual<typeof import("@/lib/cap-alerts")>(
    "@/lib/cap-alerts"
  )),
  fetchPublicAlert: vi.fn(),
}));
vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  usePathname: () => "/alerts/one",
}));

const ORANGE_ACTIVE = /Orange · Be prepared/u;
const ADVICE_FROM = /^What to do from .*18 Oct.*12:00/u;
const FROM_THEN = /^Starts .*18 Oct, 12:00 pm AST · Severe severity/u;
const NOON = /18 Oct, 12:00 pm AST$/u;
const TWO = /18 Oct, 2:00 pm AST$/u;
const SOUTH_TIMES =
  /South · from .*18 Oct, 12:00 pm AST · expected from .*18 Oct, 2:00 pm AST/u;
const CANCELLED_AT = /Cancelled · .*AST/u;
const ENDED_AT = /Ended · .*AST/u;
const WAS_ORANGE = /Was Orange · Be prepared/u;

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

async function renderPage() {
  render(
    await WarningPage({
      params: Promise.resolve({ identifier: "w1" }),
      searchParams: Promise.resolve({}),
    })
  );
}

/** What the list of facts says of this term. */
const fact = (term: string) =>
  screen.getByText(term, { selector: "dt" }).nextElementSibling?.textContent;

beforeEach(() => {
  vi.mocked(fetchPublicAlert).mockReset();
  vi.mocked(fetchEventIcons).mockResolvedValue(null);
});

describe("weather site warning page", () => {
  it("prints the colour name beside the action words while in force", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(),
      status: "ok",
    });
    await renderPage();
    expect(screen.getByText(ORANGE_ACTIVE)).toBeInTheDocument();
  });

  it("opens an ended warning grey, with Ended, the Grenada time and a colour tag", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(
        { expired_at: "2026-10-18T13:00:00Z", lifecycle_state: "EXPIRED" },
        { expires: "2026-10-18T13:00:00Z" }
      ),
      status: "ok",
    });
    const { container } = await renderPageReturn();
    expect(screen.getByText(ENDED_AT)).toBeInTheDocument();
    expect(screen.getByText(WAS_ORANGE)).toBeInTheDocument();
    expect(container.querySelector(".bg-gm-warning-grey-bg")).not.toBeNull();
  });

  it("still redirects a replaced warning to its replacement", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({ replaced_by_identifier: "w2" }),
      status: "ok",
    });
    await expect(renderPage()).rejects.toThrow("redirect:");
  });

  it("opens the cancelled warning from the link of a Cancel message without a text", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({
        info: [],
        msg_type: "Cancel",
        references: [{ identifier: "urn:w0", sequence: 0 }],
      }),
      status: "ok",
    });
    await expect(renderPage()).rejects.toThrow("redirect:/alerts/urn%3Aw0");
  });

  it("shows the own text of a Cancel message as cancelled, with a link to the warning", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(
        {
          msg_type: "Cancel",
          note: "The wind has dropped",
          references: [{ identifier: "urn:w0", sequence: 0 }],
        },
        { instruction: "Boats can go out again." }
      ),
      status: "ok",
    });
    const { container } = await renderPageReturn();
    expect(screen.getByText(CANCELLED_AT)).toBeVisible();
    expect(container.querySelector(".bg-gm-warning-grey-bg")).not.toBeNull();
    expect(screen.queryByText(ORANGE_ACTIVE)).toBeNull();
    expect(screen.queryByText("Until")).toBeNull();
    expect(screen.getByText("Reason: The wind has dropped")).toBeVisible();
    expect(screen.getByRole("heading", { name: "What to do" })).toBeVisible();
    expect(screen.getByText("Boats can go out again.")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "See the cancelled warning" })
    ).toHaveAttribute("href", "/alerts/urn%3Aw0");
  });

  it("never gives the instructions of a cancelled warning as advice for now", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(
        {
          cancellation_reason: "The wind has dropped",
          expired_at: "2026-10-18T13:00:00Z",
          lifecycle_state: "CANCELLED",
        },
        { instruction: "Leave the shore." }
      ),
      status: "ok",
    });
    await renderPage();
    expect(screen.getByText("Leave the shore.")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "What the warning said to do" })
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "What to do" })).toBeNull();
  });

  it("never shows the instructions of a part that is over while another is to come", async () => {
    const [first] = alert().info ?? [];
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({
        info: [
          {
            ...first,
            expires: "2026-10-18T13:00:00Z",
            instruction: "Leave the shore.",
            sequence: 0,
          },
          {
            ...first,
            effective: "2099-10-18T16:00:00Z",
            instruction: "Tie up the boats.",
            sequence: 1,
          },
        ],
      }),
      status: "ok",
    });
    await renderPage();
    expect(screen.getByText("Tie up the boats.")).toBeVisible();
    expect(screen.queryByText("Leave the shore.")).toBeNull();
  });

  it("never says that an ended warning is in effect now", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({
        expired_at: "2026-10-18T13:00:00Z",
        lifecycle_state: "CANCELLED",
      }),
      status: "ok",
    });
    await renderPage();
    expect(screen.queryByText("In effect now")).toBeNull();
    expect(screen.queryByText("Starts")).toBeNull();
    expect(screen.queryByText("How likely")).toBeNull();
    expect(screen.getByText("Until")).toBeVisible();
  });

  it("never keeps the advice of a Cancel message whose text is over", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(
        { msg_type: "Cancel" },
        {
          expires: "2026-10-18T13:00:00Z",
          instruction: "Boats can return until 1 pm.",
        }
      ),
      status: "ok",
    });
    await renderPage();
    expect(
      screen.getByRole("heading", { name: "What the message said to do" })
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "What to do" })).toBeNull();
    expect(screen.getByText("Advice valid until")).toBeVisible();
  });

  it("shows every other area with its own level, times and advice", async () => {
    const [part] = alert().info ?? [];
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({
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
      }),
      status: "ok",
    });
    const { container } = await renderPageReturn();
    expect(
      screen.getByRole("link", { name: "Other areas have their own level" })
    ).toHaveAttribute("href", "#other-areas");
    const others = container.querySelector("#other-areas");
    expect(others).toHaveTextContent("Red · Take action now");
    expect(others).toHaveTextContent("Violent wind in the South");
    expect(others).toHaveTextContent("South · from");
    expect(others).toHaveTextContent("What to do: Leave the shore by noon.");
  });

  it("says all clear for another area that is safe again, never its colour", async () => {
    const [part] = alert().info ?? [];
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({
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
      }),
      status: "ok",
    });
    await renderPage();
    const others = document.querySelector("#other-areas");
    expect(others).toHaveTextContent("All clear");
    expect(others).not.toHaveTextContent("Take action now");
    expect(others).toHaveTextContent("Safe again");
  });

  it("says from when the advice of a Cancel message counts", async () => {
    const later = {
      effective: "2099-10-18T16:00:00Z",
      instruction: "Boats can go out again.",
    };
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({ msg_type: "Cancel" }, later),
      status: "ok",
    });
    await renderPage();
    expect(screen.getByRole("heading", { name: ADVICE_FROM })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "What to do" })).toBeNull();
  });

  it("gives one start everywhere, and apart from when the hazard is expected", async () => {
    const times = {
      effective: "2099-10-18T16:00:00Z",
      onset: "2099-10-18T18:00:00Z",
    };
    const [part] = alert({}, { ...times, severity: "Moderate" }).info ?? [];
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({
        info: [
          { ...alert({}, times).info?.[0], id: "north" },
          { ...part, areas: [{ area_desc: "South" }], id: "south" },
        ],
      }),
      status: "ok",
    });
    await renderPage();
    expect(screen.getByText(ORANGE_ACTIVE)).toBeVisible();
    expect(screen.getByText(FROM_THEN)).toBeVisible();
    expect(screen.queryByText("In effect now")).toBeNull();
    expect(fact("Starts")).toMatch(NOON);
    expect(fact("Expected from")).toMatch(TWO);
    expect(document.querySelector("#other-areas")).toHaveTextContent(
      SOUTH_TIMES
    );
  });

  it("never says In effect now beside the time from which it is expected", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({}, { effective: null, onset: "2099-10-18T18:00:00Z" }),
      status: "ok",
    });
    await renderPage();
    expect(fact("Expected from")).toMatch(TWO);
    expect(screen.queryByText("Starts")).toBeNull();
    expect(screen.queryByText("In effect now")).toBeNull();
  });

  it("gives no second time when the hazard is expected from the start", async () => {
    const start = "2099-10-18T16:00:00Z";
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({}, { effective: start, onset: start }),
      status: "ok",
    });
    await renderPage();
    expect(fact("Starts")).toMatch(NOON);
    expect(screen.queryByText("Expected from")).toBeNull();
  });

  it("shows an unstated severity in grey words", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert({}, { severity: "Unknown" }),
      status: "ok",
    });
    await renderPage();
    expect(screen.getByText("Severity not stated")).toBeInTheDocument();
  });

  it("draws the OCHA event icon before the title and credits OCHA when icons are on", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(),
      status: "ok",
    });
    vi.mocked(fetchEventIcons).mockResolvedValue({
      credit: "Source: OCHA",
      credit_url: "https://brand.unocha.org/d/xEPytAUjC3sH/icons",
      enabled: true,
      items: [
        {
          event: "high wind",
          icon: {
            shapes: [{ attributes: { d: "M0 0h4v4z" }, tag: "path" }],
            view_box: "0 0 48 48",
          },
        },
      ],
    });
    await renderPage();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("link", { name: "Source: OCHA" })).toBeVisible();
  });

  it("shows no icon and no credit when icons are off", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: alert(),
      status: "ok",
    });
    await renderPage();
    expect(
      screen.getByRole("heading", { level: 1 }).querySelector("svg")
    ).toBeNull();
    expect(screen.queryByRole("link", { name: "Source: OCHA" })).toBeNull();
  });
});

async function renderPageReturn() {
  return render(
    await WarningPage({
      params: Promise.resolve({ identifier: "w1" }),
      searchParams: Promise.resolve({}),
    })
  );
}
