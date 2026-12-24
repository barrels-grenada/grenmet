import "server-only";

import type { ClientInstance } from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { write } from "@/lib/org-calls";
import { TENANCY_SUBJECT } from "@/lib/tenancies/pages";

/** What a 409 means when the API gave no words. */
export const CONFLICT =
  "This changed since you opened it, or that step is not possible now. Look at it as it is.";

type Form = keyof typeof TENANCY_SUBJECT;
type Input<S extends z.ZodType> = z.output<S>;

export function done(slug: string, form: Form, page: string): ActionResult {
  return {
    kind: "ok",
    message: TENANCY_SUBJECT[form],
    to: `/${encodeURIComponent(slug)}/tenancies${page}`,
  };
}

/** One write that leads back to a page of the tenancies. */
export const save = <S extends z.ZodType>(
  token: string,
  slug: string,
  form: Form,
  page: string,
  schema: S,
  operation: (client: ClientInstance) => Promise<unknown>
) =>
  write(token, slug, CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, schema, operation);
    return done(slug, form, page);
  });

/** The form routes give every action the id in the address; here it says nothing. */
export type Register<S extends z.ZodType> = (
  token: string,
  slug: string,
  register: string,
  input: Input<S>
) => Promise<ActionResult>;
