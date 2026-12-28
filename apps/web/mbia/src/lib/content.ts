import { allPages } from "content-collections";
import {
  findPage,
  inMenuOrder,
  newsByDate,
  pagesInSection,
} from "@/lib/content-utils";
import type { Section } from "@/lib/nav";
import { NAV_GROUPS } from "@/lib/nav";

const MENU_LINKS = NAV_GROUPS.flatMap((group) => group.links);

export function getSectionPages(section: Section) {
  return inMenuOrder(pagesInSection(allPages, section), MENU_LINKS);
}

export function getNews() {
  return newsByDate(allPages);
}

export function getPage(section: Section, slug: string) {
  return findPage(allPages, section, slug);
}

export function getAllPages() {
  return allPages;
}
