import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { FlashNotice } from "@/components/flash-notice";
import { NowView } from "@/components/now-view";
import { SafetyCard, SafetyCardWaiting } from "@/components/safety/now-card";
import { Shell } from "@/components/shell";
import { loadFormChoices } from "@/lib/actions";
import { env } from "@/lib/env";
import { loadPicture } from "@/lib/load-picture";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { redactForWall } from "@/lib/picture";
import { hasSafety } from "@/lib/safety/load";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Now" };

/** What a refused plain post can have wrong; the page can't know which. */
const CHECK =
  "Check that the text is there and that the time is neither in the future nor more than a year ago. What you typed was not kept.";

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
      conflict:
        "The log entry was not added. If you chose a category, it may be of another log or no longer in use. The text you typed was not kept.",
      invalid: `The log entry was not added. ${CHECK}`,
      failed: "That did not go through. The text you typed was not kept.",
    },
    incident: { invalid: `The incident was not opened. ${CHECK}` },
  });
  const session = await requireSession(`/${org}`);
  const safetyMenu = wall ? false : hasSafety(session.accessToken, org);
  // Read beside the picture, so the forms do not hold it up.
  const choicesLoad = wall
    ? undefined
    : loadFormChoices(session.accessToken, org);
  const result = await loadPicture(session.accessToken, org);
  const initialReadAt = Date.now();

  const safety = await safetyMenu;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(`/${org}`)}`);
  if (result.kind === "not-found") notFound();
  const choices = result.kind === "ok" ? await choicesLoad : undefined;

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      safety={safety}
      title={result.kind === "ok" ? `${result.organisationName}, now` : "Now"}
      wall={wall}
    >
      {result.kind === "ok" ? (
        <NowView
          choices={choices}
          initialNotice={wall ? null : notice}
          initialPicture={wall ? redactForWall(result.picture) : result.picture}
          initialReadAt={initialReadAt}
          org={org}
          publicSite={env.GMS_SITE_URL}
          wall={wall}
        />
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
      {safety ? (
        <Suspense fallback={<SafetyCardWaiting org={org} />}>
          <SafetyCard accessToken={session.accessToken} org={org} />
        </Suspense>
      ) : null}
    </Shell>
  );
}
