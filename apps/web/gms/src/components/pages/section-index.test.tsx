import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SectionIndex } from "@/components/pages/section-index";
import { isComing, NAV_SECTIONS, sectionLinks } from "@/lib/nav-sections";

it.each(["/climate", "/services", "/explore"])(
  "lists only finished pages on %s",
  (href) => {
    const section = NAV_SECTIONS.find((entry) => entry.href === href);
    if (!section) throw new Error(`Missing section ${href}`);
    const available = sectionLinks(section).filter((link) => !isComing(link));

    render(<SectionIndex href={href} />);
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href"))
    ).toEqual(available.map((link) => link.href));
  }
);
