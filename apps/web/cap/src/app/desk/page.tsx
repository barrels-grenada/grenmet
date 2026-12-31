import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { CapAlertPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import Link from "next/link";
import { AlertBoardFilter } from "@/components/desk/alert-board-filter";
import { ChannelHealth } from "@/components/desk/channel-health";
import { DeskRefused, DeskUnavailable } from "@/components/desk/desk-panels";
import {
  getIntegrations,
  listAlerts,
  listInForce,
  listReviewPending,
} from "@/lib/desk/api";
import { BOARD_STAGES, boardSections, channelChips } from "@/lib/desk/board";
import { requireDeskGate } from "@/lib/desk/gate";
import { reportError } from "@/lib/report-error";

export const metadata: Metadata = { title: "Board" };
export const dynamic = "force-dynamic";

/** Channel chips, or null when the read fails (shown as "could not be loaded"). */
async function readChannels(accessToken: string) {
  try {
    return channelChips(await getIntegrations(accessToken), Date.now());
  } catch (error) {
    reportError(error, "cap-desk-board-channels");
    return null;
  }
}

/** The warnings awaiting review and their total, or null when they cannot be read (the board then counts what it loaded). */
async function readReviewPending(accessToken: string) {
  try {
    return await listReviewPending(accessToken);
  } catch (error) {
    reportError(error, "cap-desk-board-review-pending");
    return null;
  }
}

/** Every open and in-force warning, by stage. Empty stages still show (no auto-hiding). */
export default async function DeskBoard() {
  const gate = await requireDeskGate("/desk");
  if (gate.status === "refused") return <DeskRefused email={gate.email} />;
  let lists: CapAlertPublic[][][];
  let inForce: Awaited<ReturnType<typeof listInForce>>;
  try {
    inForce = await listInForce(gate.accessToken);
    lists = await Promise.all(
      BOARD_STAGES.map((stage) =>
        Promise.all(
          stage.reads.map(
            async (state) => (await listAlerts(gate.accessToken, state)).data
          )
        )
      )
    );
  } catch (error) {
    reportError(error, "cap-desk-board");
    return <DeskUnavailable what="The warning board" />;
  }
  const reviewPending = await readReviewPending(gate.accessToken);
  const chips = gate.permissions.integrationsRead
    ? await readChannels(gate.accessToken)
    : undefined;
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          gate.permissions.create ? (
            <Link
              className="bg-primary text-body-sm text-primary-foreground inline-flex min-h-11 items-center rounded-md px-3 py-2 font-medium"
              href="/desk/new"
            >
              New warning
            </Link>
          ) : null
        }
        description="Every warning by stage. Raise-to-warning drafts from GMS alerts appear under Drafts; imported partner alerts are marked Imported and need a confirmation to publish."
        title="Warning board"
      />
      {chips === undefined ? null : <ChannelHealth chips={chips} />}
      <AlertBoardFilter
        reviewPendingTotal={reviewPending?.count}
        sections={boardSections(
          lists,
          Date.now(),
          inForce,
          reviewPending?.data
        )}
      />
    </div>
  );
}
