import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { AskToJoinForm } from "@/components/ask-to-join-form";
import {
  errorBoxClass,
  noticeBoxClass,
  textLinkClass,
} from "@/components/form-styles";
import { MyJoinRequests } from "@/components/join-requests";
import { joinApp } from "@/lib/join-app-name";
import { listMyJoinRequests } from "@/lib/join-requests";
import { OTHER_ACCOUNT, OTHER_ACCOUNT_NOTICE } from "@/lib/page-account";
import { readQueryParam } from "@/lib/query-param";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Ask to join — Barrels" };
export const dynamic = "force-dynamic";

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
  const notice = readQueryParam(params.notice);
  const sent = notice === "sent";
  const session = await requireSession(
    app
      ? `/organisations/join?${new URLSearchParams({ app: app.key })}`
      : "/organisations/join"
  );
  const staffStep = app?.staff
    ? ` A yes makes you a member only: ${app.name} opens once an administrator also sets you up as staff.${app.note ? ` ${app.note}` : ""}`
    : "";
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
          ? `Your account can't open ${app.name} yet. Name the organisation you work for, and its administrator decides.${staffStep}`
          : "Name the organisation, and its administrator decides."
      }
      title={app ? `Ask for access to ${app.name}` : "Ask to join"}
    >
      {notice === OTHER_ACCOUNT ? (
        <p className={errorBoxClass} role="alert">
          {OTHER_ACCOUNT_NOTICE}
        </p>
      ) : null}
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
        <AskToJoinForm appKey={app?.key} email={session.email} />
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
