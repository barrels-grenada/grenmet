import type { Metadata } from "next";
import { CoursePage } from "@/components/course-page";
import { mathLab } from "@/content/courses";

export const metadata: Metadata = {
  title: mathLab.name,
  description: mathLab.summary,
  alternates: { canonical: "/math-lab" },
};

export default function MathLabPage() {
  return <CoursePage course={mathLab} />;
}
