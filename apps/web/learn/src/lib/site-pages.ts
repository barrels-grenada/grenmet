import { examCourses } from "@/content/courses";
import { creoleLessonPath, creoleLessons } from "@/content/myrote";
import { env } from "@/env";

export interface SitePage {
  readonly description: string;
  readonly path: string;
  readonly title: string;
}

export interface SiteSection {
  readonly heading: string;
  readonly pages: readonly SitePage[];
}

/** Every public page, once: the sitemap and llms.txt are both built from it. */
export const siteSections: readonly SiteSection[] = [
  ...examCourses.map((course) => ({
    heading: `${course.name} (${course.subject})`,
    pages: [
      {
        path: `/${course.id}`,
        title: course.name,
        description: course.summary,
      },
      ...(course.id === "it-lab" && env.SHOW_ISLAND
        ? [
            {
              path: "/it-lab/island",
              title: "Digital Grenada",
              description:
                "A 3D computer lab, four other jobs and practice questions. A first version, not yet checked by a teacher.",
            },
          ]
        : []),
      ...course.lessons.map((lesson) => ({
        path: `/${course.id}/${lesson.slug}`,
        title: lesson.shortTitle,
        description: lesson.description,
      })),
    ],
  })),
  {
    heading: "MYROTE (Grenadian Creole)",
    pages: [
      {
        path: "/myrote",
        title: "MYROTE",
        description:
          "Everyday Grenadian Creole: five lessons, a phrasebook and phrases to practise.",
      },
      ...creoleLessons.map((lesson) => ({
        path: creoleLessonPath(lesson),
        title: lesson.title,
        description: lesson.description,
      })),
    ],
  },
];
