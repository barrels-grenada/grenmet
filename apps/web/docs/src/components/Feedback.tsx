"use client";

import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import { cn } from "@barrelsgd/ui/lib/utils";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { env } from "@/lib/env";
import { submitPageFeedback } from "@/lib/page-feedback";
import { reportError } from "@/lib/report-error";

function CheckIcon(props: React.ComponentPropsWithoutRef<"svg">) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" {...props}>
      <circle cx="10" cy="10" r="10" strokeWidth="0" />
      <path
        d="m6.75 10.813 2.438 2.437c1.218-4.469 4.062-6.5 4.062-6.5"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}

function FeedbackButton(
  props: Omit<React.ComponentPropsWithoutRef<"button">, "type" | "className">
) {
  return (
    <button
      className="px-3 text-sm font-medium text-zinc-600 transition hover:bg-zinc-900/2.5 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
      type="submit"
      {...props}
    />
  );
}

/** "Was this page helpful?" with two answers. Posts from the browser to the API. */
export function Feedback() {
  const pathname = usePathname();
  const [submitted, setSubmitted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const response = submitter?.getAttribute("data-response");
    if (response !== "yes" && response !== "no") {
      return;
    }
    setFailed(false);
    try {
      const result = await submitPageFeedback({
        apiUrl: env.NEXT_PUBLIC_API_URL,
        input: {
          pagePath: pathname,
          helpful: response === "yes",
          turnstileToken: turnstileToken ?? undefined,
        },
      });
      if (!result.ok) {
        setTurnstileReset((n) => n + 1);
        setMessage(result.message);
        setFailed(true);
        return;
      }
      setSubmitted(true);
    } catch (error) {
      reportError(error, "docs-feedback");
      setTurnstileReset((n) => n + 1);
      setMessage("We could not save your feedback. Please try again.");
      setFailed(true);
    }
  }

  return (
    <div>
      <div className="relative h-8">
        <form
          className={cn(
            "absolute inset-0 flex items-center justify-center gap-6 transition-opacity duration-300 md:justify-start",
            submitted && "pointer-events-none opacity-0"
          )}
          inert={submitted}
          onSubmit={onSubmit}
        >
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Was this page helpful?
          </p>
          <div className="group grid h-8 grid-cols-[1fr_1px_1fr] overflow-hidden rounded-full border border-zinc-900/10 dark:border-white/10">
            <FeedbackButton data-response="yes">Yes</FeedbackButton>
            <div className="bg-zinc-900/10 dark:bg-white/10" />
            <FeedbackButton data-response="no">No</FeedbackButton>
          </div>
        </form>
        {submitted && (
          <div className="absolute inset-0 flex justify-center transition-opacity delay-150 duration-300 md:justify-start starting:opacity-0">
            <div className="bg-gm-blue/5 text-gm-navy ring-gm-blue/20 dark:bg-gm-blue-ink/5 dark:text-gm-sky dark:ring-gm-sky/30 flex items-center gap-3 rounded-full py-1 pr-3 pl-1.5 text-sm ring-1 ring-inset">
              <CheckIcon className="fill-gm-blue dark:fill-gm-sky/20 dark:stroke-gm-sky h-5 w-5 flex-none stroke-white" />
              Thanks for your feedback!
            </div>
          </div>
        )}
      </div>
      {failed && (
        <p
          className="mt-1 text-center text-sm text-red-700 md:text-left dark:text-red-400"
          role="alert"
        >
          {message}
        </p>
      )}
      {/* In the page flow, below the buttons: Cloudflare shows a box here when it
          wants the reader to confirm they are human. */}
      <div
        className={cn(
          "mt-3 flex justify-center md:justify-start",
          submitted && "hidden"
        )}
      >
        <Turnstile
          onToken={setTurnstileToken}
          resetKey={turnstileReset}
          siteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
        />
      </div>
    </div>
  );
}
