"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PageIntro } from "@/components/editorial";

const RESULTS = {
  confirmed: {
    title: "You are subscribed",
    body: "Thanks for confirming. You can unsubscribe from any email we send.",
  },
  unsubscribed: {
    title: "You are unsubscribed",
    body: "We will not email you again unless you sign up again.",
  },
  invalid: {
    title: "That link is not valid",
    body: "It may have expired or already been used. You can request a new confirmation email by signing up again.",
  },
} as const;

type Result = keyof typeof RESULTS;

export function isResult(value: string | null | undefined): value is Result {
  return typeof value === "string" && Object.hasOwn(RESULTS, value);
}

export function statusCopy(result: string | null | undefined) {
  return RESULTS[isResult(result) ? result : "invalid"];
}

/**
 * Reads `?result=` in the browser: the site is a static export, so the page is
 * built once and the answer in the person's email link is read on arrival.
 */
export function SubscribeStatusView() {
  const copy = statusCopy(useSearchParams().get("result"));
  return (
    <article className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
      <PageIntro eyebrow="Newsletter" title={copy.title}>
        <p>{copy.body}</p>
      </PageIntro>
      <Link className="font-semibold underline" href="/">
        Back to Signal
      </Link>
    </article>
  );
}
