import "server-only";

import type { ClientInstance } from "@barrelsgd/api-client";
import {
  accessPassPublicSchema,
  passConditionsPublicSchema,
  passesApprove,
  passesIssue,
  passesIssueVisitor,
  passesPublishConditions,
  passesRefuse,
  passesReportLoss,
  passesResubmit,
  passesReturnApplication,
  passesReturnCard,
  passesReturnVisitor,
  passesRevoke,
  passesSaveLevel,
  passesSubmit,
  passLevelInputSchema,
  visitorPassPublicSchema,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { write } from "@/lib/org-calls";
import { levelsOf } from "@/lib/passes/data";
import type {
  applySchema,
  approveSchema,
  conditionsSchema,
  correctSchema,
  issueSchema,
  levelSchema,
  nothingSchema,
  reasonSchema,
  reviewSchema,
  visitorSchema,
} from "@/lib/passes/inputs";
import { codeOf } from "@/lib/passes/inputs";
import { PASS_SUBJECT } from "@/lib/passes/pages";

/** What a 409 means when the API gave no words */
const PASS_CONFLICT =
  "This pass changed since you opened it, or that step is not possible now. Look at it as it is.";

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
  { request, ...body }: Input<typeof applySchema>
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, accessPassPublicSchema, (client) =>
      passesSubmit({ body, client, headers: onceHeaders(request) }).unwrap()
    );
    return done(slug, "pass-new", "");
  });

export const correct = (
  token: string,
  slug: string,
  id: string,
  body: Input<typeof correctSchema>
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
  { request, ...body }: Input<typeof visitorSchema>
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, visitorPassPublicSchema, (client) =>
      passesIssueVisitor({
        body,
        client,
        headers: onceHeaders(request),
      }).unwrap()
    );
    return done(slug, "visitor-new", "/visitors");
  });

export const returnVisitor = (
  token: string,
  slug: string,
  id: string,
  page: number
) =>
  write(token, slug, PASS_CONFLICT, async (orgId) => {
    const path = { visitor_id: safeId(id) };
    await orgRequest(token, orgId, visitorPassPublicSchema, (client) =>
      passesReturnVisitor({ client, path }).unwrap()
    );
    return done(slug, "visitor-return", `/visitors?page=${page}`);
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
