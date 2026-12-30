import type {
  TrainingLessonPublic,
  TrainingProgressPerson,
  TrainingProgressPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Colleague } from "@/components/lesson-level-forms";
import { PersonRow } from "@/components/lesson-level-forms";
import { LessonList } from "@/components/lesson-list";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { SELECT_CLASS } from "@/components/setup-field";
import { TrainingTabs } from "@/components/training-tabs";
import { loadCourse, loadProgress, PROGRESS_PAGE_SIZE } from "@/lib/hr-lessons";
import { LESSON_LEVEL, leftWords, lessonTitle } from "@/lib/lesson-level";
import { lessonsOn } from "@/lib/lessons-switch";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";
import { grenadaToday } from "@/lib/read-sign-format";

export const metadata: Metadata = {
  title: "Lessons",
};

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4";

interface LessonsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    behind?: QueryValue;
    department?: QueryValue;
    page?: QueryValue;
  }>;
}

/**
 * Who is how far, at `/<orgSlug>/training/lessons`, furthest behind first. FastAPI
 * decides who is in it: a manager the department, a trainer the colleagues who need
 * the lessons they teach, everybody else only themselves.
 */
export default async function LessonsPage({
  params,
  searchParams,
}: LessonsProps) {
  if (!(await lessonsOn())) {
    notFound();
  }
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "training/lessons");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const filters = {
    behindOnly: first(query.behind) === "1",
    departmentId: (first(query.department) ?? "").slice(0, 100),
    page: pickPage(query.page),
  };
  const progress = loadProgress(accessToken, organisation.id, filters);
  const courseFor = (departmentId: string) =>
    loadCourse(accessToken, organisation.id, departmentId);
  const [load, course] = await Promise.all([
    progress,
    filters.departmentId
      ? courseFor(filters.departmentId)
      : // The department the list shows, so that both are about the same one.
        progress.then((result) =>
          courseFor((result.ok && result.value.department?.id) || "")
        ),
  ]);
  const path = `/${organisation.slug}/training/lessons`;
  const canSet = course.ok && (course.value.can_set || course.value.can_remove);
  const departmentRefused =
    filters.departmentId && !load.ok && load.reason === "not-granted";

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Lessons"
      >
        <p className="text-muted-foreground text-sm">
          Who came how far, furthest behind first. A lesson is done when
          somebody does it alone.
        </p>
      </MyScreenHeader>
      <TrainingTabs current="lessons" lessons orgSlug={organisation.slug} />
      {canSet ? (
        <Link
          className={LINK_CLASS}
          href={hrefWith(`${path}/setup`, {
            department: course.value.department?.id,
          })}
        >
          Set up lessons and paths
        </Link>
      ) : null}
      {load.ok ? (
        <>
          <Filters filters={filters} path={path} progress={load.value} />
          <People
            behindOnly={filters.behindOnly}
            orgSlug={organisation.slug}
            progress={load.value}
            trainers={
              course.ok
                ? course.value.people.map((person) => ({
                    id: person.user_id,
                    name: person.name,
                  }))
                : []
            }
          />
          <PageLinks
            hrefFor={(page) =>
              hrefWith(path, {
                behind: filters.behindOnly ? "1" : undefined,
                department: filters.departmentId,
                page: String(page),
              })
            }
            label="Lesson pages"
            page={filters.page}
            pages={Math.ceil(load.value.count / PROGRESS_PAGE_SIZE)}
          />
        </>
      ) : (
        <div>
          <p className="text-muted-foreground" role="alert">
            {load.reason === "not-granted"
              ? `You cannot see lessons in this ${departmentRefused ? "department" : "organisation"}.`
              : "We could not load the lessons just now. Refresh the page to try again."}
          </p>
          {departmentRefused ? (
            <Link className={LINK_CLASS} href={hrefWith(path, {})}>
              View available lessons
            </Link>
          ) : null}
        </div>
      )}
    </OrganisationPage>
  );
}

function Filters({
  filters,
  path,
  progress,
}: {
  filters: { behindOnly: boolean };
  path: string;
  progress: TrainingProgressPublic;
}) {
  return (
    <form
      action={path}
      className="grid gap-4 sm:flex sm:flex-wrap sm:items-end"
      method="get"
    >
      {progress.departments.length > 1 ? (
        <label className="space-y-1 text-sm" htmlFor="lessons-department">
          <span>Department</span>
          <select
            className={SELECT_CLASS}
            defaultValue={progress.department?.id}
            id="lessons-department"
            name="department"
          >
            {progress.departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          defaultChecked={filters.behindOnly}
          name="behind"
          type="checkbox"
          value="1"
        />
        Only people with lessons left
      </label>
      <Button className="min-h-11" type="submit">
        Show
      </Button>
    </form>
  );
}

function People({
  behindOnly,
  orgSlug,
  progress,
  trainers,
}: {
  behindOnly: boolean;
  orgSlug: string;
  progress: TrainingProgressPublic;
  trainers: Colleague[];
}) {
  if (progress.count === 0) {
    return (
      <p className="text-muted-foreground">
        {behindOnly && progress.lessons.length > 0
          ? "Nobody has any of the lessons shown here left."
          : "There is nobody to show here."}
      </p>
    );
  }
  if (progress.lessons.length === 0) {
    return (
      <p className="text-muted-foreground">
        This department has no lessons yet.
      </p>
    );
  }
  return (
    <ul className="divide-border divide-y rounded-lg border">
      {progress.data.map((person) => (
        <li className="px-4 py-2" key={person.user_id}>
          <Person
            lessons={progress.lessons}
            orgSlug={orgSlug}
            person={person}
            trainers={trainers}
          />
        </li>
      ))}
    </ul>
  );
}

function Person({
  lessons,
  orgSlug,
  person,
  trainers,
}: {
  lessons: TrainingLessonPublic[];
  orgSlug: string;
  person: TrainingProgressPerson;
  trainers: Colleague[];
}) {
  // Whoever may make somebody a trainer may also name who taught.
  const namesTrainers = person.cells.some((cell) =>
    cell.may_give.includes("can_teach")
  );
  const entries = person.cells.flatMap((cell) => {
    const lesson = lessons.find((item) => item.id === cell.lesson_id);
    return cell.can_withdraw && cell.entry_id && cell.level && lesson
      ? [
          {
            id: cell.entry_id,
            label: `${lessonTitle(lesson)}: ${LESSON_LEVEL[cell.level].label}`,
          },
        ]
      : [];
  });
  return (
    <PersonRow
      entries={entries}
      lessons={lessons}
      orgSlug={orgSlug}
      person={person}
      submissionId={crypto.randomUUID()}
      summary={
        <>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block font-medium break-words">{person.name}</span>
            {person.paths.length > 0 ? (
              <span className="text-muted-foreground block text-sm">
                {person.paths.join(", ")}
              </span>
            ) : null}
          </span>
          <span className="text-sm tabular-nums">
            {leftWords(person.left, person.cells.length)}
          </span>
        </>
      }
      today={grenadaToday()}
      trainers={namesTrainers ? trainers : []}
    >
      {person.can_open_record ? (
        <Link
          className={LINK_CLASS}
          href={hrefWith(`/${orgSlug}/training/lessons/record`, {
            person: person.user_id,
          })}
        >
          Lesson record to print
        </Link>
      ) : null}
      {person.cells.length > 0 ? (
        <LessonList cells={person.cells} lessons={lessons} orgSlug={orgSlug} />
      ) : (
        <p className="text-muted-foreground text-sm">
          Not on a path with lessons yet.
        </p>
      )}
    </PersonRow>
  );
}
