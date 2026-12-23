import type {
  TrainingRequirementList,
  TrainingRequirementPublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  AddRequirement,
  RemoveRequirement,
} from "@/components/training-requirement-forms";
import { TrainingTabs } from "@/components/training-tabs";
import { loadTrainingRequirements } from "@/lib/hr-training";
import { periodWords } from "@/lib/training-status";

export const metadata: Metadata = {
  title: "Required training",
};

export const dynamic = "force-dynamic";

interface RequirementsProps {
  params: Promise<{ orgSlug: string }>;
}

interface DepartmentGroup {
  id: string;
  items: TrainingRequirementPublic[];
  name: string;
}

/** One group per department: those with requirements, and those to set them for. */
function byDepartment(list: TrainingRequirementList): DepartmentGroup[] {
  const groups = new Map<string, DepartmentGroup>();
  for (const department of list.departments) {
    groups.set(department.id, {
      id: department.id,
      items: [],
      name: department.name,
    });
  }
  for (const item of list.data) {
    const group = groups.get(item.department_id) ?? {
      id: item.department_id,
      items: [],
      name: item.department_name,
    };
    group.items.push(item);
    groups.set(group.id, group);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What each department and position needs, at `/<orgSlug>/training/requirements`.
 * FastAPI decides which departments are shown and which the person may change.
 */
export default async function RequirementsPage({ params }: RequirementsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "training/requirements");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadTrainingRequirements(accessToken, organisation.id);

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Required training"
      >
        <p className="text-muted-foreground text-sm">
          The training each department or position needs, and how long it
          counts.
        </p>
      </MyScreenHeader>
      <TrainingTabs current="requirements" orgSlug={organisation.slug} />
      {load.ok ? (
        <Departments list={load.value} orgSlug={organisation.slug} />
      ) : (
        <p className="text-muted-foreground" role="alert">
          {load.reason === "not-granted"
            ? "You cannot see required training in this organisation."
            : "We could not load the required training just now. Refresh the page to try again."}
        </p>
      )}
    </OrganisationPage>
  );
}

function Departments({
  list,
  orgSlug,
}: {
  list: TrainingRequirementList;
  orgSlug: string;
}) {
  const groups = byDepartment(list);
  if (groups.length === 0) {
    return (
      <p className="text-muted-foreground">
        There is no required training you can see here. The training you need
        yourself is under My training.
      </p>
    );
  }
  const courses = [
    ...new Set(list.data.map((item) => item.course_name)),
  ].sort();
  return (
    <>
      {list.count > list.data.length ? (
        <p className="text-muted-foreground text-sm">
          Showing the first {list.data.length} of {list.count} requirements.
        </p>
      ) : null}
      {groups.map((group) => {
        const editable = list.departments.find((item) => item.id === group.id);
        return (
          <section
            aria-labelledby={`department-${group.id}`}
            className="space-y-3"
            key={group.id}
          >
            <h2 className="text-lg font-semibold" id={`department-${group.id}`}>
              {group.name}
            </h2>
            {group.items.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                Nothing is required yet.
              </p>
            ) : (
              <ul className="divide-border divide-y rounded-lg border">
                {group.items.map((item) => (
                  <li
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                    key={item.id}
                  >
                    <div className="min-w-0">
                      <p className="font-medium break-words">
                        {item.course_name}
                      </p>
                      <p className="text-muted-foreground">
                        {item.position ?? "Everybody"} ·{" "}
                        {periodWords(item.valid_months)}
                      </p>
                    </div>
                    {item.can_remove ? (
                      <RemoveRequirement
                        courseName={item.course_name}
                        orgSlug={orgSlug}
                        requirementId={item.id}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {editable ? (
              <details>
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
                  Add required training
                </summary>
                <AddRequirement
                  courses={courses}
                  department={editable}
                  orgSlug={orgSlug}
                />
              </details>
            ) : null}
          </section>
        );
      })}
    </>
  );
}
