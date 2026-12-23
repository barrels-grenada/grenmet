import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LinkedAlert } from "@/components/linked-alert";
import { fetchPublicAlert } from "@/lib/cap";

vi.mock("@/lib/cap", () => ({ fetchPublicAlert: vi.fn() }));

const STARTS = /^Starts .*18 Oct/u;
const ANY_TIME = /In effect|Starts|Until/u;

/** A made-up warning whose text counts from and until these years. */
async function show(from: string, until: string, replacement?: string) {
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
        },
      ],
      lifecycle_state: "PUBLISHED",
      msg_type: "Alert",
      replaced_by_identifier: replacement,
      sent: "2026-10-01T12:00:00Z",
      status: "Actual",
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

  it.each(["2026", "2098"])(
    "says Replaced and no time when another one took its place (from %s)",
    async (from) => {
      await show(from, "2099", "made-up-2");
      expect(screen.getByText("Replaced")).toBeVisible();
      expect(screen.getByRole("complementary")).not.toHaveTextContent(ANY_TIME);
    }
  );
});
