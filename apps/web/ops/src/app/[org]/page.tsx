import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { LINK } from "@/components/controls";
import { FlashNotice } from "@/components/flash-notice";
import { NowView } from "@/components/now-view";
import { SafetyCard, SafetyCardWaiting } from "@/components/safety/now-card";
import { Shell } from "@/components/shell";
import { WriterProvider } from "@/components/writer";
import { loadFormChoices } from "@/lib/actions";
import { env } from "@/lib/env";
import { loadPicture } from "@/lib/load-picture";
import { hasRequests } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { redactForWall } from "@/lib/picture";
import { hasSafety } from "@/lib/safety/load";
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
  const menu = wall
    ? ([false, false] as const)
    : Promise.all([hasSafety(session.accessToken, org), hasRequests(org)]);
  const result = await loadPicture(session.accessToken, org);
  const initialReadAt = Date.now();

  const [safety, requests] = await menu;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const choices =
    result.kind === "ok" && !wall
      ? await loadFormChoices(session.accessToken, org)
      : undefined;

  return (
    <Shell
      account={session.userId}
      email={session.email}
      name={session.name}
      org={org}
      safety={safety}
      title={result.kind === "ok" ? `${result.organisationName}, now` : "Now"}
      wall={wall}
    >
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
      {requests ? (
        <section
          aria-label="Requests"
          className="bg-card space-y-1 rounded-md border p-4"
        >
          <h2 className="font-semibold">Requests</h2>
          <a className={LINK} href={`/${encodeURIComponent(org)}/requests`}>
            Open the request inbox
          </a>
        </section>
      ) : null}
      {safety ? (
        <Suspense fallback={<SafetyCardWaiting org={org} />}>
          <SafetyCard accessToken={session.accessToken} org={org} />
        </Suspense>
      ) : null}
    </Shell>
  );
}
