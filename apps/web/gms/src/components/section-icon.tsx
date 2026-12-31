import type { LucideIcon } from "lucide-react";
import {
  BookOpenIcon,
  BriefcaseIcon,
  ChartLineIcon,
  CloudSunIcon,
  InfoIcon,
  TriangleAlertIcon,
  WavesIcon,
} from "lucide-react";

const SECTION_ICONS: Record<string, LucideIcon> = {
  "/about": InfoIcon,
  "/alerts": TriangleAlertIcon,
  "/climate": ChartLineIcon,
  "/explore": BookOpenIcon,
  "/marine": WavesIcon,
  "/services": BriefcaseIcon,
  "/weather": CloudSunIcon,
};

/** The symbol of a section, the same in the menu and at the top of its pages. */
export function sectionIcon(href: string): LucideIcon | undefined {
  return SECTION_ICONS[href];
}
