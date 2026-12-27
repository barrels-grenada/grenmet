import type { Metadata } from "next";
import { CoursePage } from "@/components/course-page";
import { itLab } from "@/content/courses";

export const metadata: Metadata = {
  title: itLab.name,
  description: itLab.summary,
  alternates: { canonical: "/it-lab" },
};

export default function ItLabPage() {
  return <CoursePage course={itLab} />;
}
