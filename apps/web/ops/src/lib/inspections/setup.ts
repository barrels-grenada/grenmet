import "server-only";

import type {
  PlanAssignee,
  PlanPublic,
  TemplateDetail,
} from "@barrelsgd/api-client";
import {
  inspectionMeSchema,
  inspectionsCreateAirfieldStarter,
  inspectionsCreatePlan,
  inspectionsCreateTemplate,
  inspectionsGetMe,
  inspectionsGetTemplate,
  inspectionsListPlaces,
  inspectionsListPlanAssignees,
  inspectionsListPlans,
  inspectionsListTemplates,
  inspectionsPublishTemplate,
  inspectionsSaveTemplateDraft,
  inspectionsUpdatePlan,
  placeListSchema,
  planAssigneeListSchema,
  planListSchema,
  planPublicSchema,
  templateDetailSchema,
  templateListSchema,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type { Changed, Refused } from "@/lib/inspections/drafts";
import {
  move,
  print,
  removePoint,
  renamePart,
  savePoint,
  unfinished,
} from "@/lib/inspections/drafts";
import { INSPECTION_SUBJECT } from "@/lib/inspections/pages";
import type {
  ChecklistInput,
  ChecklistStep,
  NewChecklist,
  NewPlan,
  PlanChange,
  PlanStep,
} from "@/lib/inspections/setup-inputs";
import { isDrafted } from "@/lib/inspections/setup-words";
import { DRAFT_NOTE, STARTER_BODY, STARTERS } from "@/lib/inspections/starters";
import { SAVED_ALREADY } from "@/lib/once";
import { load, write } from "@/lib/org-calls";

/** Checklists and plans, for the people who set up the rounds (#1881). */

/** All at once: FastAPI holds at most 200 plans, and gives up to 1,000 rows. */
const ALL = { page: 1, size: 1000 };

export const CHECKLIST_CONFLICT =
  "Somebody changed this checklist since you opened it, so nothing was saved now. Look at it as it is now.";
export const LAST_POINT =
  "A checklist needs at least one point. Add another one first.";
export const NAME_TAKEN =
  "There is one with this name already. Look at the list, or choose another name.";
export const PLAN_CONFLICT =
  "Somebody changed this plan since you opened it, so nothing was saved now. Look at it as it is now.";

async function setupKeys(token: string, orgId: string) {
  const { can, user_id } = await orgRequest(
    token,
    orgId,
    inspectionMeSchema,
    (client) => inspectionsGetMe({ client }).unwrap()
  );
  return {
    id: user_id,
    plan: can.includes("inspections.plans.write"),
    publish: can.includes("inspections.templates.publish"),
    write: can.includes("inspections.templates.write"),
  };
}

const allChecklists = (token: string, orgId: string) =>
  orgRequest(token, orgId, templateListSchema, (client) =>
    inspectionsListTemplates({ client, query: ALL }).unwrap()
  );

const allPlans = (token: string, orgId: string) =>
  orgRequest(token, orgId, planListSchema, (client) =>
    inspectionsListPlans({ client, query: ALL }).unwrap()
  );

const oneChecklist = (token: string, orgId: string, id: string) => {
  const path = { template_id: safeId(id) };
  return orgRequest(token, orgId, templateDetailSchema, (client) =>
    inspectionsGetTemplate({ client, path }).unwrap()
  );
};

export function loadChecklists(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [checklists, may] = await Promise.all([
      allChecklists(token, orgId),
      setupKeys(token, orgId),
    ]);
    return { checklists: checklists.data, may };
  });
}

export function loadChecklist(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [checklist, may] = await Promise.all([
      oneChecklist(token, orgId, id),
      setupKeys(token, orgId),
    ]);
    return { checklist, may };
  });
}

/**
 * Who can be named on a plan; null when it could not be read. FastAPI gives the
 * list only to somebody who may plan.
 */
async function assigneesOf(
  token: string,
  orgId: string
): Promise<PlanAssignee[] | null> {
  try {
    const { data } = await orgRequest(
      token,
      orgId,
      planAssigneeListSchema,
      (client) => inspectionsListPlanAssignees({ client }).unwrap()
    );
    return data;
  } catch {
    return null;
  }
}

export function loadPlans(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const keys = setupKeys(token, orgId);
    const [plans, checklists, may, places, people] = await Promise.all([
      allPlans(token, orgId),
      allChecklists(token, orgId),
      keys,
      // Suggestions only: the page works without them.
      orgRequest(token, orgId, placeListSchema, (client) =>
        inspectionsListPlaces({ client }).unwrap()
      ).catch(() => ({ data: [] as string[] })),
      keys.then(({ plan }) => (plan ? assigneesOf(token, orgId) : null)),
    ]);
    return {
      checklists: checklists.data,
      may,
      people,
      places: places.data,
      plans: plans.data,
    };
  });
}

/** What is worked on: the draft, or what is in use when there is none. */
export function sectionsOf(checklist: TemplateDetail) {
  return (checklist.draft ?? checklist.published)?.sections ?? [];
}

const sameName = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

const checklistAt = (slug: string, id: string) =>
  `/${encodeURIComponent(slug)}/inspections/checklists/${encodeURIComponent(id)}`;

/** The titles and points of a checklist, to compare two by. */
const outlineOf = (
  sections: readonly { criteria: readonly { label: string }[]; title: string }[]
) =>
  JSON.stringify(
    sections.map(({ criteria, title }) => [
      title,
      criteria.map(({ label }) => label),
    ])
  );

/** Whether a checklist is still as this form makes it: then it was sent again. */
function isFresh({ draft, published }: TemplateDetail, input: NewChecklist) {
  if (published || draft?.version !== 1 || draft.revision !== 1) return false;
  // FastAPI makes this one, so what it holds is not known here.
  if (input.starter === "airfield") return draft.sections.length > 1;
  const sections =
    input.starter === "own"
      ? [{ criteria: [{ label: input.label }], title: input.part }]
      : STARTER_BODY[input.starter].sections;
  return outlineOf(draft.sections) === outlineOf(sections);
}

/**
 * FastAPI takes no key for a new checklist, so a second send is known by its name
 * and by what it holds.
 */
export function makeChecklist(
  token: string,
  slug: string,
  input: NewChecklist
) {
  const made = (id: string): ActionResult => ({
    kind: "ok",
    message: INSPECTION_SUBJECT["checklist-new"],
    to: checklistAt(slug, id),
  });
  return write(token, slug, NAME_TAKEN, async (orgId) => {
    const name =
      input.starter === "own" ? input.name : STARTERS[input.starter].name;
    const { data } = await allChecklists(token, orgId);
    const other = data.find((checklist) => sameName(checklist.name, name));
    if (other) {
      return isFresh(await oneChecklist(token, orgId, other.id), input)
        ? made(other.id)
        : { kind: "conflict", message: NAME_TAKEN };
    }
    const { id } = await orgRequest(
      token,
      orgId,
      templateDetailSchema,
      (client) => {
        if (input.starter === "airfield") {
          return inspectionsCreateAirfieldStarter({ client }).unwrap();
        }
        const body =
          input.starter === "own"
            ? {
                name,
                sections: [
                  {
                    criteria: [
                      {
                        key: "p_first",
                        kind: "pass_fail" as const,
                        label: input.label,
                        require_note: "on_fail" as const,
                      },
                    ],
                    key: "s_first",
                    title: input.part,
                  },
                ],
              }
            : STARTER_BODY[input.starter];
        return inspectionsCreateTemplate({ body, client }).unwrap();
      }
    );
    return made(id);
  });
}

/** The print of the name and the description, for the form that changes them. */
export const describedAs = ({
  description,
  name,
}: Pick<TemplateDetail, "description" | "name">) => print([name, description]);

/** A ready draft says that nobody approved it, until it is published. */
const keptNote = (checklist: TemplateDetail, description: string) =>
  isDrafted(checklist) && !description.includes(DRAFT_NOTE)
    ? `${DRAFT_NOTE} ${description}`.trim().slice(0, 4000)
    : description;

/** FastAPI's words when the draft is not the one that was read (`service.py`). */
const RACED = "Somebody else saved this checklist since you opened it";
const TRIES = 2;

const REFUSALS: Record<Refused | "raced", ActionResult> = {
  changed: { kind: "conflict", message: CHECKLIST_CONFLICT },
  last: { kind: "failed", message: LAST_POINT },
  raced: { kind: "conflict", message: CHECKLIST_CONFLICT },
  twice: { kind: "conflict", message: SAVED_ALREADY },
};

function draftChange(
  form: `checklist-${Exclude<ChecklistStep, "publish">}`,
  make: (
    checklist: TemplateDetail
  ) => Changed | { description: string; name: string },
  anchor?: string
) {
  /** One read, change and save. FastAPI refuses it when somebody saved in between. */
  async function once(
    token: string,
    orgId: string,
    id: string
  ): Promise<Refused | "raced" | "saved"> {
    const checklist = await oneChecklist(token, orgId, id);
    const base = checklist.draft ?? checklist.published;
    const now = sectionsOf(checklist);
    const made = make(checklist);
    if (typeof made === "string") return made;
    if (made === now) return "saved";
    const body = {
      ...(Array.isArray(made)
        ? { sections: made }
        : { ...made, sections: now }),
      based_on: base && { revision: base.revision, version: base.version },
    };
    const path = { template_id: safeId(id) };
    try {
      await orgRequest(token, orgId, templateDetailSchema, (client) =>
        inspectionsSaveTemplateDraft({ body, client, path }).unwrap()
      );
      return "saved";
    } catch (error) {
      if (error instanceof OpsApiError && error.detail === RACED) {
        return "raced";
      }
      throw error;
    }
  }
  return (token: string, slug: string, id: string): Promise<ActionResult> =>
    write(token, slug, CHECKLIST_CONFLICT, async (orgId) => {
      let outcome = await once(token, orgId, id);
      // Two people can save different points at the same moment: read again.
      for (let again = 0; outcome === "raced" && again < TRIES; again += 1) {
        outcome = await once(token, orgId, id);
      }
      if (outcome !== "saved") return REFUSALS[outcome];
      return {
        kind: "ok",
        message: INSPECTION_SUBJECT[form],
        to: `${checklistAt(slug, id)}${anchor ? `#${anchor}` : ""}`,
      };
    });
}

/** One change to a checklist, from what its form sent. */
export const CHECKLIST_CHANGES: {
  [S in ChecklistStep]: (
    input: ChecklistInput<S>
  ) => ReturnType<typeof draftChange>;
} = {
  describe: ({ description, name, seen }) =>
    draftChange("checklist-describe", (checklist) => {
      const made = {
        description: keptNote(checklist, description ?? ""),
        name,
      };
      // Sent again after a lost answer: it stands already.
      if (describedAs(made) === describedAs(checklist)) {
        return sectionsOf(checklist);
      }
      return describedAs(checklist) === seen ? made : "changed";
    }),
  move: (input) =>
    draftChange(
      "checklist-move",
      (checklist) => move(sectionsOf(checklist), input),
      `${input.what}-${input.key}`
    ),
  part: (input) =>
    draftChange(
      "checklist-part",
      (checklist) => renamePart(sectionsOf(checklist), input),
      `part-${input.key}`
    ),
  point: (input) =>
    draftChange(
      "checklist-point",
      (checklist) => savePoint(sectionsOf(checklist), input),
      input.key && `point-${input.key}`
    ),
  publish:
    ({ revision, version }) =>
    (token, slug, id) =>
      write(token, slug, CHECKLIST_CONFLICT, async (orgId) => {
        const { draft, published } = await oneChecklist(token, orgId, id);
        const done: ActionResult = {
          kind: "ok",
          message: INSPECTION_SUBJECT["checklist-publish"],
          to: checklistAt(slug, id),
        };
        // Sent again after a lost answer: this version is in use already.
        if (published?.version === version && published.revision === revision) {
          return done;
        }
        const [first] = unfinished(draft?.sections ?? []);
        if (first) {
          return {
            kind: "failed",
            message: `Say how serious a fault is at: ${first.label}`,
          };
        }
        const path = { template_id: safeId(id) };
        await orgRequest(token, orgId, templateDetailSchema, (client) =>
          inspectionsPublishTemplate({
            body: { revision, version },
            client,
            path,
          }).unwrap()
        );
        return done;
      }),
  remove: (input) =>
    draftChange("checklist-remove", (checklist) =>
      removePoint(sectionsOf(checklist), input)
    ),
};

/** What the form of a plan can change; pausing has its own button. */
export function plannedAs(plan: PlanPublic) {
  const { active: _active, ...rest } = plan;
  return print(rest);
}

const plansAt = (slug: string) =>
  `/${encodeURIComponent(slug)}/inspections/plans`;

export function makePlan(token: string, slug: string, input: NewPlan) {
  return write(token, slug, PLAN_CONFLICT, async (orgId) => {
    const { name: given, ...plan } = input.plan;
    const [plans, checklists] = await Promise.all([
      allPlans(token, orgId),
      allChecklists(token, orgId),
    ]);
    const checklist = checklists.data.find((c) => c.id === input.template_id);
    const name =
      given ??
      [checklist?.name ?? "Round", plan.location]
        .filter(Boolean)
        .join(", ")
        .slice(0, 120)
        .trim();
    const body = {
      ...plan,
      // Not on the form when the list of people could not be read: nobody then.
      assignee_user_id: plan.assignee_user_id ?? null,
      name,
      template_id: input.template_id,
    };
    const done: ActionResult = {
      kind: "ok",
      message: INSPECTION_SUBJECT["plan-new"],
      to: plansAt(slug),
    };
    // FastAPI takes no key for a new plan, so a second send is known by its name
    // and by what it holds.
    const other = plans.data.find((one) => sameName(one.name, name));
    if (other) {
      return other.active && isPlanned(other, body)
        ? done
        : { kind: "conflict", message: NAME_TAKEN };
    }
    await orgRequest(token, orgId, planPublicSchema, (client) =>
      inspectionsCreatePlan({ body, client }).unwrap()
    );
    return done;
  });
}

/** Whether the plan holds all that is asked for; what is left out stays as it is. */
function isPlanned(plan: PlanPublic, body: object): boolean {
  return Object.entries(body).every(
    ([field, value]) =>
      value === undefined ||
      print(value) === print(plan[field as keyof PlanPublic])
  );
}

export function changePlan(step: PlanStep, { body, seen }: PlanChange) {
  return (token: string, slug: string, id: string) =>
    write(token, slug, PLAN_CONFLICT, async (orgId) => {
      const done: ActionResult = {
        kind: "ok",
        message: INSPECTION_SUBJECT[`plan-${step}`],
        to: plansAt(slug),
      };
      if (seen !== undefined) {
        const { data } = await allPlans(token, orgId);
        const plan = data.find((one) => one.id === id);
        // Sent again after a lost answer: it stands already.
        if (plan && isPlanned(plan, body)) return done;
        if (!plan || plannedAs(plan) !== seen) {
          return { kind: "conflict", message: PLAN_CONFLICT };
        }
      }
      const path = { plan_id: safeId(id) };
      await orgRequest(token, orgId, planPublicSchema, (client) =>
        inspectionsUpdatePlan({ body, client, path }).unwrap()
      );
      return done;
    });
}
