import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/llms.txt/route";
import { fetchActive, fetchPast } from "@/lib/cap-api";
import HomePage from "./page";

vi.mock("@/lib/cap-api", () => ({ fetchActive: vi.fn(), fetchPast: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SITE_URL: "https://cap.example.test" },
}));
vi.mock("@/lib/event-icons", () => ({
  fetchEventIcons: () => Promise.resolve(null),
}));

const NOTHING = /There are no weather alerts in effect/u;
const WHERE = "Read below where and when it starts.";
const STARTS = /· starts Sun 18 Oct, 14:00$/u;
const ACTIVE = /· 1 active$/u;

/** An alert whose text counts from and until these years. */
function alert(
  identifier: string,
  [from, until]: [string, string],
  top: Record<string, unknown> = {}
) {
  return {
    identifier,
    info: [
      {
        areas: [{ area_desc: "Grenada" }],
        certainty: "Likely",
        description: "Made-up text",
        effective: from,
        event: "High wind",
        expires: until,
        headline: `Wind ${identifier}`,
        id: `part of ${identifier}`,
        language: "en",
        severity: "Extreme",
        urgency: "Expected",
      },
    ],
    lifecycle_state: "PUBLISHED",
    msg_type: "Alert",
    references: [],
    sent: "2026-10-01T12:00:00Z",
    status: "Actual",
    ...top,
  } as unknown as CapAlertPublicView;
}

const END = "2099-12-31T18:00:00Z";
const later = alert("later", ["2099-10-18T18:00:00Z", END]);
const active = alert("active", ["2026-10-01T12:00:00Z", END]);

const answer = <T,>(data: T) => ({
  data,
  fetchedAt: new Date(),
  status: "ok" as const,
});

function list(...alerts: CapAlertPublicView[]) {
  vi.mocked(fetchActive).mockResolvedValue(answer(alerts));
}

beforeEach(() => {
  vi.mocked(fetchPast).mockResolvedValue(answer([]));
});

const llms = async () => (await GET()).text();

describe("the start page and the text list", () => {
  it("say that there is nothing only when nothing is out", async () => {
    list();
    render(await HomePage());
    expect(screen.getByText("No active alerts")).toBeVisible();
    expect(screen.getByText(NOTHING)).toBeVisible();
    expect(await llms()).toContain("No alert is in force right now.");
  });

  it("name an alert that starts later, with its start, and do not count it", async () => {
    list(later);
    render(await HomePage());
    expect(screen.getByText("1 alert starts later")).toBeVisible();
    expect(screen.getByText(WHERE)).toBeVisible();
    expect(screen.queryByText("No active alerts")).toBeNull();
    expect(screen.queryByText(NOTHING)).toBeNull();
    const section = screen.getByRole("region", {
      name: "Alerts that start later",
    });
    expect(
      within(section).getByRole("link", { name: "Wind later" })
    ).toHaveAttribute("href", "/alerts/later");
    expect(section).toHaveTextContent("starts Sun 18 Oct, 14:00");
    expect(await llms()).toContain("Starts 2099-10-18T18:00:00Z");
  });

  it("keep it apart from an alert in effect", async () => {
    list(later, active);
    render(await HomePage());
    expect(screen.getByText(ACTIVE)).toBeVisible();
    expect(screen.queryByText(WHERE)).toBeNull();
    const section = screen.getByRole("region", {
      name: "Alerts that start later",
    });
    expect(within(section).queryByText("Wind active")).toBeNull();
    expect(screen.getByRole("link", { name: "Wind active" })).toBeVisible();
  });

  it("name the later part of an alert in effect, never All clear before it", async () => {
    const clear = {
      ...active,
      info: [
        ...(active.info ?? []).map((part) => ({
          ...part,
          response_types: ["AllClear"],
        })),
        ...(later.info ?? []),
      ],
    } as unknown as CapAlertPublicView;
    list(clear);
    render(await HomePage());
    expect(screen.getByText("1 alert starts later")).toBeVisible();
    expect(screen.queryByText(ACTIVE)).toBeNull();
    const section = screen.getByRole("region", {
      name: "Alerts that start later",
    });
    expect(section).toHaveTextContent("Red · Take action now · High wind");
    expect(
      within(section).getByRole("link", { name: "Wind later" })
    ).toHaveAttribute("href", "/alerts/active");
    const text = await llms();
    expect(text).toContain("## Alerts that start later");
    expect(text).toContain("Starts 2099-10-18T18:00:00Z");
  });

  it("list an All Clear to come, and count it as no alert", async () => {
    list({
      ...later,
      info: later.info?.map((part) => ({
        ...part,
        response_types: ["AllClear"],
      })),
    } as CapAlertPublicView);
    render(await HomePage());
    expect(screen.getByText("No active alerts")).toBeVisible();
    expect(screen.getByText(NOTHING)).toBeVisible();
    expect(screen.queryByText(WHERE)).toBeNull();
    expect(screen.getByRole("link", { name: "Wind later" })).toBeVisible();
  });

  it("name an Update that starts later from the moment it is out", async () => {
    // It ended the warning before it, so the list holds nothing else.
    list(
      alert("update", ["2099-10-18T18:00:00Z", END], {
        msg_type: "Update",
        references: [{ identifier: "active", sequence: 0 }],
      })
    );
    render(await HomePage());
    expect(screen.getByText(STARTS)).toBeVisible();
    expect(screen.queryByText("No active alerts")).toBeNull();
    expect(screen.queryByText(ACTIVE)).toBeNull();
    expect(await llms()).toContain("/alerts/update");
  });
});
