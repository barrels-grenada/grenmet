"use server";

// Start your business (ADR-0066, #2048). The browser sends only what the person
// typed and chose; the account comes from the session and FastAPI decides
// everything else (one business per account, the trial, the starter services,
// the person check). Success goes straight to the new business's agenda, where
// "Complete your setup" takes over.

import type { BookingSignupCreate } from "@barrelsgd/api-client";
import {
  bookingSignupCreatePropertiesTemplateAnyOfEnum,
  ResponseError,
} from "@barrelsgd/api-client";
import { redirect } from "next/navigation";
import { z } from "zod";
import { parseBusinessType } from "@/lib/business-types";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { signupFailure } from "@/lib/signup-errors";
import type { ActionState } from "@/lib/studio-action-state";
import { createMyBusiness } from "@/lib/studio-api";
import { isUuid } from "@/lib/studio-view";

const RETURN_TO = "/studio/signup";
const TEMPLATES = Object.values(bookingSignupCreatePropertiesTemplateAnyOfEnum);

const signupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter your business name.")
    .max(120, "Keep the business name to 120 characters or fewer."),
  town: z.string().trim().max(80, "Keep the town to 80 characters or fewer."),
  businessType: z
    .string()
    .refine(
      (value) => parseBusinessType(value) !== undefined,
      "Choose what kind of business it is."
    ),
  template: z
    .string()
    .refine(
      (value) =>
        value === "" || (TEMPLATES as readonly string[]).includes(value),
      "Choose a starting list of services, or none."
    ),
  turnstileToken: z.string().max(2048),
  idempotencyKey: z.string().refine(isUuid, "Reload the page and try again."),
});

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

export async function startBusinessAction(
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo: RETURN_TO })}`);
  }
  const parsed = signupSchema.safeParse({
    name: text(formData, "name"),
    town: text(formData, "town"),
    businessType: text(formData, "businessType"),
    template: text(formData, "template"),
    turnstileToken: text(formData, "turnstileToken"),
    idempotencyKey: text(formData, "idempotencyKey"),
  });
  if (!parsed.success) {
    return {
      status: "error",
      kind: "invalid",
      message: parsed.error.issues[0]?.message ?? "Check the form.",
      nextStep: "Fix it and press Create my business again.",
    };
  }
  const input = parsed.data;
  const body: BookingSignupCreate = {
    name: input.name,
    business_type: parseBusinessType(input.businessType) ?? "other",
    town: input.town || null,
    template: input.template
      ? (input.template as BookingSignupCreate["template"])
      : null,
    turnstile_token: input.turnstileToken || null,
  };
  let slug: string;
  try {
    const receipt = await createMyBusiness(
      session.accessToken,
      input.idempotencyKey,
      body
    );
    slug = receipt.slug;
  } catch (error) {
    if (!ResponseError.is(error) || error.status >= 500) {
      reportError(error, "bookings-signup");
    }
    return { status: "error", ...signupFailure(error) };
  }
  redirect(`/studio/${encodeURIComponent(slug)}/agenda`);
}
