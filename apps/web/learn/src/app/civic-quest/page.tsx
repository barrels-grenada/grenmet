import type { Metadata } from "next";
import { CoursePage } from "@/components/course-page";
import { civicQuest } from "@/content/courses";

export const metadata: Metadata = {
  title: civicQuest.name,
  description: civicQuest.summary,
  alternates: { canonical: "/civic-quest" },
};

export default function CivicQuestPage() {
  return <CoursePage course={civicQuest} />;
}
