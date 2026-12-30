import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AskForAccess } from "@/components/ask-for-access";
import { FlashNotice } from "@/components/flash-notice";
import { Shell } from "@/components/shell";
import { WriterProvider } from "@/components/writer";
import { menuFor } from "@/lib/menu";
import type { NoticeWords } from "@/lib/notice";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { requireSession } from "@/lib/session";

/** Controls a thumb can hit, the same on every report page. */
export const LINK =
  "hover:bg-muted inline-flex min-h-12 items-center gap-2 rounded-md border px-4";
export const BUTTON =
  "bg-primary text-primary-foreground inline-flex min-h-12 items-center justify-center gap-2 rounded-md px-5 font-medium";
export const FIELD =
  "bg-background mt-1 block min-h-12 w-full rounded-md border px-3 py-2 text-base";

type Outcome<T> =
  | { kind: "ok"; organisationName: string; data: T }
  | { kind: "signed-out" | "not-found" | "no-access" | "unavailable" };

/**
 * One frame for the report pages: session, the notice of the last form, the
 * read, and plain words when the read did not work.
 */
export async function ReportFrame<T>({
  children,
  load,
  module = "the ops log",
  org,
  path,
  title,
  what,
  words,
}: {
  children: (data: T, organisationName: string) => React.ReactNode;
  load: (accessToken: string) => Promise<Outcome<T>>;
  /** What has to be switched on for this page, for example "the ops log". */
  module?: string;
  org: string;
  /** The page's own address, without the query. */
  path: string;
  title: string;
  /** What could not be read, for example "The actions". */
  what: string;
  words?: NoticeWords;
}) {
  const flash = flashOn(await cookies(), path);
  const session = await requireSession(path);
  const menuRead = menuFor(session.accessToken, org);
  const result = await load(session.accessToken);
  const menu = await menuRead;
  if (result.kind === "signed-out") {
    redirect(`/signin?returnTo=${encodeURIComponent(path)}`);
  }
  if (result.kind === "not-found") notFound();
  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={menu}
      name={session.name}
      org={org}
      title={
        result.kind === "ok" ? `${result.organisationName}, ${title}` : title
      }
    >
      <FlashNotice notice={noticeFromFlash(flash, words)} />
      {result.kind === "ok" ? (
        <WriterProvider id={session.userId}>
          {children(result.data, result.organisationName)}
        </WriterProvider>
      ) : (
        <div role="alert">
          <p>
            {result.kind === "no-access"
              ? `${what} are not part of your role, or ${module} is not switched on for this organisation.`
              : `${what} could not be loaded. Try again in a moment.`}
          </p>
          {result.kind === "no-access" ? <AskForAccess /> : null}
        </div>
      )}
    </Shell>
  );
}
