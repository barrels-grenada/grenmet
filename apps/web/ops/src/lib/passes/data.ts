import "server-only";

import type { PassSearch } from "@barrelsgd/api-client";
import {
  accessPassPageSchema,
  accessPassPublicSchema,
  paginatedResponsePassColleagueSchema,
  passCheckPublicSchema,
  passConditionsCurrentSchema,
  passesCheck,
  passesExportOwn,
  passesGetMe,
  passesListColleagues,
  passesListLevels,
  passesListVisitors,
  passesReadApplication,
  passesReadConditions,
  passesSearch,
  passLevelInputSchema,
  passMeSchema,
  visitorPassPageSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { load } from "@/lib/org-calls";
import type { checkNumberSchema, findSchema } from "@/lib/passes/inputs";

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

export const levelsOf = (token: string, orgId: string) =>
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
  body: z.output<typeof checkNumberSchema>
) =>
  ask(token, slug, (orgId) =>
    orgRequest(token, orgId, passCheckPublicSchema, (client) =>
      passesCheck({ body, client }).unwrap()
    )
  );

export const findPasses = (
  token: string,
  slug: string,
  { q }: z.output<typeof findSchema>
) => ask(token, slug, (orgId) => searchFor(token, orgId, { q }, FOUND));
