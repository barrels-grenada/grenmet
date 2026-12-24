import "server-only";

import type { ClientInstance, PassSearch } from "@barrelsgd/api-client";
import {
  accessPassPageSchema,
  accessPassPublicSchema,
  paginatedResponsePassColleagueSchema,
  passCheckPublicSchema,
  passConditionsCurrentSchema,
  passConditionsPublicSchema,
  passesApprove,
  passesCheck,
  passesExportOwn,
  passesGetMe,
  passesIssue,
  passesIssueVisitor,
  passesListColleagues,
  passesListLevels,
  passesListVisitors,
  passesPublishConditions,
  passesReadApplication,
  passesReadConditions,
  passesRefuse,
  passesReportLoss,
  passesResubmit,
  passesReturnApplication,
  passesReturnCard,
  passesReturnVisitor,
  passesRevoke,
  passesSaveLevel,
  passesSearch,
  passesSubmit,
  passLevelInputSchema,
  passMeSchema,
  visitorPassPageSchema,
  visitorPassPublicSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { load, write } from "@/lib/org-calls";
import type {
  applySchema,
  approveSchema,
  checkNumberSchema,
  conditionsSchema,
  findSchema,
  issueSchema,
  levelSchema,
  nothingSchema,
  reasonSchema,
  reviewSchema,
  visitorSchema,
} from "@/lib/passes/inputs";
import { codeOf } from "@/lib/passes/inputs";
import { PASS_SUBJECT } from "@/lib/passes/pages";

/** What a 409 means when the API gave no words; also for scripts-off notices. */
export const PASS_CONFLICT =
  "This pass changed since you opened it, or that step is not possible now. Look at it as it is.";

const OWN = 100;
const TEAM = 100;
const FOUND = 20;
/** The most FastAPI gives at once. */
const ALL = 1000;

export const passMe = cache((token: string, orgId: string) =>
  orgRequest(token, orgId, passMeSchema, (client) =>
    passesGetMe({ client }).unwrap()
  )
);

const levelsOf = (token: string, orgId: string) =>
  orgRequest(token, orgId, z.array(passLevelInputSchema), (client) =>
    passesListLevels({ client }).unwrap()
  );

const conditionsOf = async (token: string, orgId: string) => {
  const { current } = await orgRequest(
    token,
    orgId,
    passConditionsCurrentSchema,
    (client) => passesReadConditions({ client }).unwrap()
  );
  return current;
};

const ownOf = async (token: string, orgId: string) => {
  const { data } = await orgRequest(
    token,
    orgId,
    accessPassPageSchema,
    (client) => passesExportOwn({ client, query: { size: OWN } }).unwrap()
  );
  return data;
};

const searchFor = (
  token: string,
  orgId: string,
  body: PassSearch,
  size: number
) =>
  orgRequest(token, orgId, accessPassPageSchema, (client) =>
    passesSearch({ body, client, query: { size } }).unwrap()
  );

/** The person's own passes and, for the security team, the list they chose. */
export function loadPasses(token: string, slug: string, filter: PassSearch) {
  return load(token, slug, async (orgId) => {
    const me = await passMe(token, orgId);
    const can = new Set(me.can);
    const [own, team] = await Promise.all([
      can.has("passes.applications.export") ? ownOf(token, orgId) : null,
      can.has("passes.applications.read")
        ? searchFor(token, orgId, filter, TEAM)
        : null,
    ]);
    return { can, own, team };
  });
}

/** What the application form fills in; `id` is the person's own pass it is about. */
export function loadApply(token: string, slug: string, id?: string) {
  return load(token, slug, async (orgId) => {
    const me = await passMe(token, orgId);
    const can = new Set(me.can);
    const [levels, conditions, own] = await Promise.all([
      levelsOf(token, orgId),
      conditionsOf(token, orgId),
      can.has("passes.applications.export") ? ownOf(token, orgId) : [],
    ]);
    const about = own.find((pass) => pass.id === id) ?? null;
    if (id && !about) throw new OpsApiError(404);
    return { about, can, conditions, levels, me, own };
  });
}
export type ApplyData = Extract<
  Awaited<ReturnType<typeof loadApply>>,
  { kind: "ok" }
>["data"];

const readPass = (token: string, orgId: string, id: string) =>
  orgRequest(token, orgId, accessPassPublicSchema, (client) =>
    passesReadApplication({ client, path: { pass_id: safeId(id) } }).unwrap()
  );

export function loadPass(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [me, levels, pass] = await Promise.all([
      passMe(token, orgId),
      levelsOf(token, orgId),
      readPass(token, orgId, id),
    ]);
    const previous = pass.previous_id
      ? await readPass(token, orgId, pass.previous_id)
      : null;
    const level = levels.find((l) => l.code === pass.level_code && l.enabled);
    return { can: new Set(me.can), level: level ?? null, pass, previous };
  });
}

export function loadSettings(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [me, levels, conditions] = await Promise.all([
      passMe(token, orgId),
      levelsOf(token, orgId),
      conditionsOf(token, orgId),
    ]);
    return { can: new Set(me.can), conditions, levels };
  });
}

/** Visitor passes that are out; the API says which are past their time. */
export function loadVisitors(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const can = new Set((await passMe(token, orgId)).can);
    const list = (overdue: boolean) =>
      orgRequest(token, orgId, visitorPassPageSchema, (client) =>
        passesListVisitors({ client, query: { overdue, size: TEAM } }).unwrap()
      );
    const [out, late, colleagues] = await Promise.all([
      list(false),
      list(true),
      can.has("passes.visitors.issue")
        ? orgRequest(
            token,
            orgId,
            paginatedResponsePassColleagueSchema,
            (client) =>
              passesListColleagues({ client, query: { size: ALL } }).unwrap()
          )
        : null,
    ]);
    const names = colleagues?.data.flatMap(({ name }) => (name ? [name] : []));
    return {
      can,
      count: out.count,
      late: new Set(late.data.map(({ id }) => id)),
      names: [...new Set(names)],
      out: out.data,
    };
  });
}

type Form = keyof typeof PASS_SUBJECT;
type Input<S extends z.ZodType> = z.output<S>;

function done(slug: string, form: Form, page: string): ActionResult {
  return {
    kind: "ok",
    message: PASS_SUBJECT[form],
    to: `/${encodeURIComponent(slug)}/passes${page}`,
  };
}

/** One step on one pass. */
function step(
  token: string,
  slug: string,
  id: string,
  form: Form,
  operation: (
    client: ClientInstance,
    path: { pass_id: string }
  ) => Promise<unknown>
) {
  return write(token, slug, PASS_CONFLICT, async (orgId) => {
    const path = { pass_id: safeId(id) };
    await orgRequest(token, orgId, accessPassPublicSchema, (client) =>
      operation(client, path)
    );
    // An applicant cannot open the security team's page of a pass.
    const page = form === "pass-correct" ? "" : `/${encodeURIComponent(id)}`;
    return done(slug, form, page);
  });
}

export const apply = (
  token: string,
  slug: string,
  body: Input<typeof applySchema>
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, accessPassPublicSchema, (client) =>
      passesSubmit({ body, client }).unwrap()
    );
    return done(slug, "pass-new", "");
  });

export const correct = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof applySchema>
) =>
  step(token, slug, id, "pass-correct", (client, path) =>
    passesResubmit({ body, client, path }).unwrap()
  );

export const approve = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof approveSchema>
) =>
  step(token, slug, id, "pass-approve", (client, path) =>
    passesApprove({ body, client, path }).unwrap()
  );

export const sendBack = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof reviewSchema>
) =>
  step(token, slug, id, "pass-return", (client, path) =>
    passesReturnApplication({ body, client, path }).unwrap()
  );

export const refuse = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof reviewSchema>
) =>
  step(token, slug, id, "pass-refuse", (client, path) =>
    passesRefuse({ body, client, path }).unwrap()
  );

export const issue = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof issueSchema>
) =>
  step(token, slug, id, "pass-issue", (client, path) =>
    passesIssue({ body, client, path }).unwrap()
  );

export const reportLost = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof reasonSchema>
) =>
  step(token, slug, id, "pass-lost", (client, path) =>
    passesReportLoss({ body, client, path }).unwrap()
  );

export const revoke = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof reasonSchema>
) =>
  step(token, slug, id, "pass-revoke", (client, path) =>
    passesRevoke({ body, client, path }).unwrap()
  );

export const returnCard = (
  token: string,
  slug: string,
  id: string,
  _: Input<typeof nothingSchema>
) =>
  step(token, slug, id, "pass-return-card", (client, path) =>
    passesReturnCard({ client, path }).unwrap()
  );

export const addVisitor = (
  token: string,
  slug: string,
  body: Input<typeof visitorSchema>
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, visitorPassPublicSchema, (client) =>
      passesIssueVisitor({ body, client }).unwrap()
    );
    return done(slug, "visitor-new", "/visitors");
  });

export const returnVisitor = (token: string, slug: string, id: string) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    const path = { visitor_id: safeId(id) };
    await orgRequest(token, orgId, visitorPassPublicSchema, (client) =>
      passesReturnVisitor({ client, path }).unwrap()
    );
    return done(slug, "visitor-return", "/visitors");
  });

export const saveLevel = (
  token: string,
  slug: string,
  {
    code: given,
    enabled,
    label,
    max_months,
    ...shown
  }: Input<typeof levelSchema>
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    const code = given || codeOf(label);
    if (!given) {
      if (!code) {
        return {
          kind: "failed",
          message: "Give the level a name with letters or digits in it.",
        };
      }
      // Saving a code that exists changes that level.
      const levels = await levelsOf(token, orgId);
      if (levels.some((level) => level.code === code)) {
        return {
          kind: "conflict",
          message: "There is a level with this name already. Change that one.",
        };
      }
    }
    const body = {
      code,
      enabled: given ? enabled : true,
      label,
      max_months,
      replaces: given
        ? {
            code,
            enabled: shown["shown.enabled"],
            label: shown["shown.label"] ?? "",
            max_months: shown["shown.max_months"],
          }
        : null,
    };
    await orgRequest(token, orgId, passLevelInputSchema, (client) =>
      passesSaveLevel({ body, client }).unwrap()
    );
    return done(slug, "pass-level", "/settings");
  });

export const publishConditions = (
  token: string,
  slug: string,
  body: Input<typeof conditionsSchema>
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, passConditionsPublicSchema, (client) =>
      passesPublishConditions({ body, client }).unwrap()
    );
    return done(slug, "pass-conditions", "/settings");
  });

/** A read by post, because a number or a name must not stand in an address. */
async function ask<T>(
  token: string,
  slug: string,
  read: (orgId: string) => Promise<T>
): Promise<T | ActionResult> {
  const answer = await load(token, slug, read);
  if (answer.kind === "ok") return answer.data;
  if (answer.kind === "signed-out" || answer.kind === "not-found") {
    return { kind: answer.kind };
  }
  return answer.kind === "no-access"
    ? { kind: "forbidden", message: "This is not part of your role." }
    : { kind: "failed", message: "No answer came back. Try again." };
}

export const checkNumber = (
  token: string,
  slug: string,
  body: Input<typeof checkNumberSchema>
) =>
  ask(token, slug, (orgId) =>
    orgRequest(token, orgId, passCheckPublicSchema, (client) =>
      passesCheck({ body, client }).unwrap()
    )
  );

export const findPasses = (
  token: string,
  slug: string,
  { q }: Input<typeof findSchema>
) => ask(token, slug, (orgId) => searchFor(token, orgId, { q }, FOUND));
