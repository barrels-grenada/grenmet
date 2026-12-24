import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LinkedAlert } from "@/components/linked-alert";
import { fetchPublicAlert } from "@/lib/cap";

vi.mock("@/lib/cap", () => ({ fetchPublicAlert: vi.fn() }));

const STARTS = /^Starts .*18 Oct/u;
const ALL_CLEAR = /^All clear$/u;
const ALL_CLEAR_FROM = /^All clear from .*18 Oct/u;
const A_WARNING = /warning/iu;
const ANY_TIME = /In effect|Starts|Until/u;
const TO_COME =
  /This message also says.*Red[^:]*: Made-up flood\. Saint Andrew, from .*18 Oct/u;

/** A made-up warning whose text counts from and until these years. */
async function show(
  from: string,
  until: string,
  replacement?: string,
  part: object = {},
  more: object[] = [],
  message: object = {}
) {
  vi.mocked(fetchPublicAlert).mockResolvedValue({
    alert: {
      identifier: "made-up",
      info: [
        {
          areas: [{ area_desc: "Carriacou" }],
          description: "Made-up text",
          effective: `${from}-10-18T16:00:00Z`,
          event: "High wind",
          expires: `${until}-10-19T16:00:00Z`,
          headline: "Made-up wind",
          id: "part",
          language: "en",
          severity: "Severe",
          ...part,
        },
        ...more,
      ],
      lifecycle_state: "PUBLISHED",
      msg_type: "Alert",
      replaced_by_identifier: replacement,
      sent: "2026-10-01T12:00:00Z",
      status: "Actual",
      ...message,
    } as unknown as CapAlertPublicView,
    status: "ok",
  });
  const { unmount } = render(await LinkedAlert({ identifier: "made-up" }));
  return unmount;
}

describe("an official warning in a post", () => {
  it("says In effect only between its start and its end", async () => {
    const close = await show("2026", "2099");
    expect(screen.getByText("In effect")).toBeVisible();
    close();
    const closeLater = await show("2098", "2099");
    expect(screen.getByText(STARTS)).toBeVisible();
    expect(screen.queryByText("In effect")).toBeNull();
    closeLater();
    await show("2020", "2021");
    expect(screen.getByText("Ended")).toBeVisible();
  });

  it.each([
    ["2026", ALL_CLEAR],
    ["2098", ALL_CLEAR_FROM],
  ])(
    "calls an All Clear one, never a warning in effect (from %s)",
    async (from, words) => {
      await show(from, "2099", undefined, { response_types: ["AllClear"] });
      const box = screen.getByRole("complementary", {
        name: "Official message: High wind",
      });
      expect(screen.getByText(words)).toBeVisible();
      expect(box).not.toHaveTextContent(ANY_TIME);
      expect(box).not.toHaveTextContent(A_WARNING);
      expect(
        screen.getByRole("link", { name: "Read the message" })
      ).toBeVisible();
    }
  );

  const flood = {
    areas: [{ area_desc: "Saint Andrew" }],
    description: "Made-up text",
    effective: "2098-10-18T16:00:00Z",
    event: "Flood",
    expires: "2099-10-19T16:00:00Z",
    headline: "Made-up flood",
    id: "later",
    language: "en",
    severity: "Extreme",
  };

  it("does not leave a part to come behind the words All clear", async () => {
    const clear = { response_types: ["AllClear"] };
    await show("2026", "2099", undefined, clear, [flood]);
    expect(screen.getByText(ALL_CLEAR)).toBeVisible();
    expect(screen.getByRole("complementary")).toHaveTextContent(TO_COME);
  });

  it("names no other part of a message that another one replaced", async () => {
    await show("2026", "2099", "made-up-2", {}, [flood]);
    expect(screen.getByRole("complementary")).not.toHaveTextContent(
      "Made-up flood"
    );
  });

  it.each([
    { msg_type: "Cancel" },
    { lifecycle_state: "CANCELLED" },
    { lifecycle_state: "EXPIRED" },
  ])(
    "names no part to come of a message that has ended (%o)",
    async (ended) => {
      await show("2026", "2099", undefined, {}, [flood], ended);
      const box = screen.getByRole("complementary");
      expect(screen.getByText("Ended")).toBeVisible();
      expect(box).not.toHaveTextContent("Red");
      expect(box).not.toHaveTextContent("Made-up flood");
    }
  );

  it.each(["2026", "2098"])(
    "says Replaced and no time when another one took its place (from %s)",
    async (from) => {
      await show(from, "2099", "made-up-2");
      expect(screen.getByText("Replaced")).toBeVisible();
      expect(screen.getByRole("complementary")).not.toHaveTextContent(ANY_TIME);
    }
  );
});
