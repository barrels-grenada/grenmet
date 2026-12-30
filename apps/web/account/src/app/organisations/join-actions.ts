"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { joinApp } from "@/lib/join-app-name";
import {
  askToJoin,
  decideJoinRequest,
  describeAnswerFailure,
  describeAskFailure,
  withdrawJoinRequest,
} from "@/lib/join-requests";
import { errorStatus } from "@/lib/org-rewards-errors";
import {
  ACCOUNT_FIELD,
  accountRefusal,
  OTHER_ACCOUNT,
} from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { signInPath } from "@/lib/sign-in-path";

// Outcomes become fixed notice codes, so no message is reflected from a URL. What
// the person typed never goes into a URL either.

const REQUEST_ID = /^jreq_[a-f0-9]{8,64}$/u;
const ORGANISATION_ID = /^[A-Za-z0-9_-]{1,100}$/u;
const MAX_NAME = 120;
const UNAUTHORIZED = 401;

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function joinPath(
  app: string | null,
  notice?: string
): "/organisations/join" | `/organisations/join?${string}` {
  const params = new URLSearchParams();
  if (app) params.set("app", app);
  if (notice) params.set("notice", notice);
  const query = params.toString();
  return query ? `/organisations/join?${query}` : "/organisations/join";
}

/** The token of the account the page was opened for: it shows that person's rows. */
async function tokenOfPage(
  formData: FormData,
  returnTo: string,
  otherAccount: Route
): Promise<string> {
  const session = await getSession();
  if (!session) redirect(signInPath(returnTo));
  if (accountRefusal(formData.get(ACCOUNT_FIELD), session.userId)) {
    redirect(otherAccount);
  }
  return session.accessToken;
}

const OTHER_ACCOUNT_LIST: Route = `/organisations?notice=${OTHER_ACCOUNT}`;

/** Runs a call; a session that ended goes to sign-in, a refusal becomes a code. */
async function outcomeOf<T extends string>(
  run: () => Promise<unknown>,
  describe: (error: unknown) => T | "failed",
  returnTo: string,
  area: string
): Promise<T | "failed" | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (errorStatus(error) === UNAUTHORIZED) {
      redirect(signInPath(returnTo, { expired: true }));
    }
    const failure = describe(error);
    if (failure === "failed") reportError(error, area);
    return failure;
  }
}

/** What was wrong and what the person typed: a form keeps it, an address never does. */
export interface AskToJoinState {
  notice: string;
  organisation: string;
}

export async function askToJoinAction(
  _previous: AskToJoinState,
  formData: FormData
): Promise<AskToJoinState> {
  const app = joinApp(field(formData, "app"))?.key ?? null;
  const organisation = field(formData, "organisation");
  const token = await tokenOfPage(
    formData,
    joinPath(app),
    joinPath(app, OTHER_ACCOUNT)
  );
  if (organisation.length < 2 || organisation.length > MAX_NAME) {
    return { notice: "invalid", organisation };
  }
  const failure = await outcomeOf(
    () => askToJoin(token, organisation, app),
    describeAskFailure,
    joinPath(app),
    "organisations-ask-to-join"
  );
  revalidatePath("/organisations");
  if (failure) return { notice: failure, organisation };
  redirect(joinPath(app, "sent"));
}

export async function withdrawJoinRequestAction(
  formData: FormData
): Promise<never> {
  const id = field(formData, "request");
  const token = await tokenOfPage(
    formData,
    "/organisations",
    OTHER_ACCOUNT_LIST
  );
  if (!REQUEST_ID.test(id)) redirect("/organisations");
  const failure = await outcomeOf(
    () => withdrawJoinRequest(token, id),
    describeAnswerFailure,
    "/organisations",
    "organisations-withdraw-join-request"
  );
  revalidatePath("/organisations");
  redirect(`/organisations?notice=${failure ?? "request-cancelled"}`);
}

export async function answerJoinRequestAction(
  formData: FormData
): Promise<never> {
  const id = field(formData, "request");
  const organisationId = field(formData, "organisation");
  const answer = field(formData, "answer");
  const token = await tokenOfPage(
    formData,
    "/organisations",
    OTHER_ACCOUNT_LIST
  );
  if (
    !(REQUEST_ID.test(id) && ORGANISATION_ID.test(organisationId)) ||
    (answer !== "accept" && answer !== "decline")
  ) {
    redirect("/organisations");
  }
  const failure = await outcomeOf(
    () => decideJoinRequest(token, organisationId, id, answer === "accept"),
    describeAnswerFailure,
    "/organisations",
    "organisations-answer-join-request"
  );
  revalidatePath("/organisations");
  const done = answer === "accept" ? "request-accepted" : "request-declined";
  redirect(`/organisations?notice=${failure ?? done}`);
}
