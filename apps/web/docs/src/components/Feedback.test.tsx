import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Feedback } from "./Feedback";

const CHECK_BELOW_ANSWERS =
  /<\/form><\/div>.*<div class="[^"]*"><div data-check="human"><\/div><\/div>/u;

vi.mock("@barrelsgd/ui/components/ui/turnstile", () => ({
  Turnstile: () => <div data-check="human" />,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

describe("docs Feedback", () => {
  it("puts the human check below the box that holds Yes and No", () => {
    // The answers are laid over their fixed-height box, so a check inside that
    // box covers them.
    expect(renderToStaticMarkup(<Feedback />)).toMatch(CHECK_BELOW_ANSWERS);
  });
});
