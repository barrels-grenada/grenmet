import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { FlashNotice } from "@/components/flash-notice";
import { NowView } from "@/components/now-view";
import { SafetyCard, SafetyCardWaiting } from "@/components/safety/now-card";
import { Shell } from "@/components/shell";
import { ReportCard } from "@/components/tickets/report-link";
import { WriterProvider } from "@/components/writer";
import { loadFormChoices } from "@/lib/actions";
import { env } from "@/lib/env";
import { loadPicture } from "@/lib/load-picture";
import { menuFor } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { redactForWall } from "@/lib/picture";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Now" };

export default async function NowPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ wall?: string }>;
}) {
  const { org } = await params;
  const { wall: wallParam } = await searchParams;
  const wall = wallParam === "1";
  // The notice comes only from a cookie a real form post just set.
  const flash = flashOn(await cookies(), `/${org}`);
  // Here "entry" is only the quick log entry, whose text a redirect loses.
  const notice = noticeFromFlash(flash, {
    entry: {
      conflict: "The log entry was not added. The text you typed was not kept.",
      failed: "That did not go through. The text you typed was not kept.",
      "other-person":
        "Somebody else signed in on this browser after the page was opened, so nothing was saved. The text you typed was not kept.",
      "out-of-date":
        "The page was out of date, so nothing was saved. It is up to date now: enter it again. The text you typed was not kept.",
    },
  });
  // A screen on the wall comes back as one after a sign-in or an unlock.
  const here = wall ? `/${org}?wall=1` : `/${org}`;
  const session = await requireSession(here);
  const menuRead = wall ? undefined : menuFor(session.accessToken, org);
  const result = await loadPicture(session.accessToken, org);
  const initialReadAt = Date.now();

  const menu = await menuRead;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const choices =
    result.kind === "ok" && !wall
      ? await loadFormChoices(session.accessToken, org)
      : undefined;

  const title =
    result.kind === "ok" ? `${result.organisationName}, now` : "Now";

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={menu}
      name={session.name}
      org={org}
      title={title}
      wall={wall}
    >
      <h1 className="sr-only">{title}</h1>
      {result.kind === "ok" ? (
        <WriterProvider id={wall ? undefined : session.userId}>
          <NowView
            choices={choices}
            initialNotice={wall ? null : notice}
            initialPicture={
              wall ? redactForWall(result.picture) : result.picture
            }
            initialReadAt={initialReadAt}
            org={org}
            publicSite={env.GMS_SITE_URL}
            wall={wall}
          />
        </WriterProvider>
      ) : (
        <>
          <FlashNotice notice={wall ? null : notice} />
          <p role="alert">
            {result.kind === "no-access"
              ? "The operations picture is not switched on for this organisation, or your role does not include it."
              : "The operations picture could not be loaded. Try again in a moment."}
          </p>
        </>
      )}
      {menu?.safety ? (
        <Suspense fallback={<SafetyCardWaiting org={org} />}>
          <SafetyCard accessToken={session.accessToken} org={org} />
        </Suspense>
      ) : null}
      {wall ? null : (
        <Suspense fallback={null}>
          <ReportCard />
        </Suspense>
      )}
    </Shell>
  );
}
