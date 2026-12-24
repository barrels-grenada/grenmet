import "server-only";

import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import type { ActionResult } from "@/lib/actions";
import type { FLEET_SUBJECT } from "@/lib/fleet/pages";
import { fleetFormPage } from "@/lib/fleet/pages";

type Post = (
  request: Request,
  org: string,
  id: string,
  back: string
) => Promise<Response>;

/** One step on one record: its form, its notice and what it does. */
export const post =
  <S extends z.ZodType>(
    schema: S,
    form: keyof typeof FLEET_SUBJECT,
    run: (
      token: string,
      slug: string,
      id: string,
      input: z.output<S>
    ) => Promise<ActionResult>
  ): Post =>
  (request, org, id, back) =>
    handleAction(
      request,
      Promise.resolve({ org }),
      schema,
      form,
      (token, slug, input) => run(token, slug, id, input),
      back
    );

/** The write route `/api/org/<org>/<part>/<id>/<step>` over a table of steps. */
export const stepRoute =
  (part: "keys" | "vehicles", steps: ReadonlyMap<string, Post>) =>
  async (
    request: Request,
    { params }: { params: Promise<{ id: string; org: string; step: string }> }
  ) => {
    const { id, org, step } = await params;
    const run = steps.get(step);
    const back = fleetFormPage(
      encodeURIComponent(org),
      `${part}/${encodeURIComponent(id)}/${step}`
    );
    if (!(run && back)) {
      return NextResponse.json({ error: "not-found" }, { status: 404 });
    }
    return run(request, org, id, back);
  };
