import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SectionIndex } from "@/components/pages/section-index";
import { isComing, NAV_SECTIONS, sectionLinks } from "@/lib/nav-sections";

it.each(["/climate", "/services", "/explore"])(
  "lists available pages first on %s and keeps menu order within each set",
  (href) => {
    const section = NAV_SECTIONS.find((entry) => entry.href === href);
    if (!section) throw new Error(`Missing section ${href}`);
    const links = sectionLinks(section);
    const available = links.filter((link) => !isComing(link));
    const coming = links.filter(isComing);

    render(<SectionIndex href={href} />);
    const cards = screen.getAllByRole("link");
    expect(cards.map((card) => card.getAttribute("href"))).toEqual(
      [...available, ...coming].map((link) => link.href)
    );
    for (const card of cards.slice(available.length)) {
      expect(card).toHaveTextContent("Coming");
    }
  }
);
