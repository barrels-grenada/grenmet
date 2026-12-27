import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  noticeBoxClass,
  textLinkClass,
} from "@/components/form-styles";
import { MyJoinRequests } from "@/components/join-requests";
import { PendingButton } from "@/components/pending-button";
import { joinApp } from "@/lib/join-app-name";
import { listMyJoinRequests } from "@/lib/join-requests";
import { readQueryParam } from "@/lib/query-param";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { askToJoinAction } from "../join-actions";

export const metadata: Metadata = { title: "Ask to join — Barrels" };
export const dynamic = "force-dynamic";

const PROBLEMS: Readonly<Record<string, string>> = {
  "already-member":
    "You are already part of this organisation. Go back to your organisations.",
  failed: "That didn't work. Try again.",
  invalid: "Type the organisation's name or code, from 2 to 120 characters.",
  "too-many":
    "You have five open requests. Cancel one below before you ask again.",
  unverified:
    "Confirm your email address first, so the administrator knows it is you. Sign in once with a code sent to your email.",
  wait: "You asked many times in the last hour. Try again later.",
};

interface PageProps {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Where every "you don't have access" page leads. The person names the
 * organisation themselves: there is no list, and the page never says whether a
 * name was found.
 */
export default async function AskToJoinPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const app = joinApp(readQueryParam(params.app));
  const notice = readQueryParam(params.notice) ?? "";
  const sent = notice === "sent";
  const problem = Object.hasOwn(PROBLEMS, notice)
    ? PROBLEMS[notice]
    : undefined;
  const session = await requireSession(
    app
      ? `/organisations/join?${new URLSearchParams({ app: app.key })}`
      : "/organisations/join"
  );
  let mine: Awaited<ReturnType<typeof listMyJoinRequests>> = [];
  try {
    mine = await listMyJoinRequests(session.accessToken);
  } catch (error) {
    reportError(error, "organisations-join-requests");
  }

  return (
    <AccountPage
      current="organisations"
      description={
        app
          ? `Your account can't open ${app.name} yet. Name the organisation you work for, and its administrator decides.`
          : "Name the organisation, and its administrator decides."
      }
      title={app ? `Ask for access to ${app.name}` : "Ask to join"}
    >
      {sent ? (
        <div className={noticeBoxClass} role="status">
          <p className="font-medium">Your request is on its way.</p>
          <p className="mt-1">
            The administrator gets an email and you get one when they answer.
            Nothing yet after a day or two? Check the name with them, or ask for
            their code. For privacy we can&apos;t tell you if a name is wrong.
          </p>
        </div>
      ) : (
        <form action={askToJoinAction} className="max-w-md space-y-5">
          {app ? <input name="app" type="hidden" value={app.key} /> : null}
          {problem ? (
            <p className={errorBoxClass} id="join-problem" role="alert">
              {problem}
            </p>
          ) : null}
          <div className="space-y-2">
            <label className={labelClass} htmlFor="organisation">
              Organisation name or code
            </label>
            <input
              aria-describedby={
                problem ? "join-problem organisation-hint" : "organisation-hint"
              }
              aria-invalid={notice === "invalid" || undefined}
              autoComplete="organization"
              className={inputClass}
              id="organisation"
              maxLength={120}
              minLength={2}
              name="organisation"
              required
            />
            <p className="text-muted-foreground text-sm" id="organisation-hint">
              Write the full name, or the code your administrator gave you.
            </p>
          </div>
          <p className="text-muted-foreground text-sm">
            They will see your name and{" "}
            <span className="text-foreground break-words">{session.email}</span>
            . Asking gives no access by itself.
          </p>
          <PendingButton pendingLabel="Sending…">Send request</PendingButton>
        </form>
      )}
      <MyJoinRequests requests={mine} />
      <p>
        <Link className={textLinkClass} href="/organisations">
          Go to your organisations
        </Link>
      </p>
    </AccountPage>
  );
}
