import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { FlashNotice } from "@/components/flash-notice";
import { WriterProvider } from "@/components/writer";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import type { OpsSession } from "@/lib/session";
import { requireSession } from "@/lib/session";
import type { Failed } from "@/lib/tickets/load";
import { load } from "@/lib/tickets/load";
import { ticketsOn } from "@/lib/tickets/switch";

const WHY: Record<Exclude<Failed, "not-found">, string> = {
  "no-access":
    "This page is not part of your role. Tickets are for people with an employment record at the airport, and each list is for its own team.",
  unavailable: "The tickets could not be loaded. Try again in a moment.",
};

/**
 * Around every ticket page: the release switch, the session, the notice of the last
 * form, the read, and plain words when the read did not work.
 */
export async function TicketFrame<T>({
  children,
  here,
  path,
  read,
}: {
  children: (data: T, session: OpsSession) => ReactNode;
  /** The address with its query, for the way back after a sign-in. */
  here?: string;
  /** The page's own address, without the query. */
  path: string;
  read: (accessToken: string) => Promise<T>;
}) {
  if (!(await ticketsOn())) notFound();
  const notice = noticeFromFlash(flashOn(await cookies(), path));
  const session = await requireSession(here ?? path);
  const result = await load(here ?? path, () => read(session.accessToken));
  if (result.kind === "not-found") notFound();
  return (
    <div className="space-y-6">
      <FlashNotice notice={notice} />
      {result.kind === "ok" ? (
        <WriterProvider id={session.userId}>
          {children(result.data, session)}
        </WriterProvider>
      ) : (
        <p role="alert">{WHY[result.kind]}</p>
      )}
    </div>
  );
}
