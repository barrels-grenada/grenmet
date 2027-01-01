import type { Metadata } from "next";
import { CoursePage } from "@/components/course-page";
import { itLab } from "@/content/courses";
import { env } from "@/env";

export const metadata: Metadata = {
  title: itLab.name,
  description: itLab.summary,
  alternates: { canonical: "/it-lab" },
};

/** A plain link: the game needs a full page load, both ways. */
function IslandCard() {
  return (
    <a
      className="ui-card ui-press hover:bg-muted focus-visible:ring-ring mt-10 flex max-w-2xl flex-col p-5 focus-visible:ring-2 focus-visible:outline-none"
      href="/it-lab/island"
    >
      <span className="text-muted-foreground text-sm">3D game</span>
      <span className="mt-2 text-lg font-bold">Digital Grenada</span>
      <span className="text-muted-foreground mt-1.5 text-sm">
        Take a computer apart, follow a photo to London and fix a spreadsheet. A
        first version that a teacher has not checked yet.
      </span>
    </a>
  );
}

export default function ItLabPage() {
  return (
    <CoursePage
      course={itLab}
      extra={env.SHOW_ISLAND ? <IslandCard /> : null}
    />
  );
}
