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

export { BUTTON, FIELD, LINK } from "@/components/controls";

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
  org,
  part = "the ops log",
  path,
  title,
  what,
  words,
}: {
  children: (data: T, organisationName: string) => React.ReactNode;
  load: (accessToken: string) => Promise<Outcome<T>>;
  org: string;
  /** What has to be switched on for this page, for example "the ops log". */
  part?: string;
  /** The page's own address, without the query. */
  path: string;
  title: string;
  /** What could not be read, for example "The actions". */
  what: string;
  /** The page's words for the notice, which can depend on what it read. */
  words?: NoticeWords | ((data: T) => NoticeWords);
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
  const read = result.kind === "ok" ? result.data : undefined;
  const said = typeof words === "function" ? read && words(read) : words;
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
      <FlashNotice notice={noticeFromFlash(flash, said)} />
      {result.kind === "ok" ? (
        <WriterProvider id={session.userId}>
          {children(result.data, result.organisationName)}
        </WriterProvider>
      ) : (
        <div role="alert">
          <p>
            {result.kind === "no-access"
              ? `Your role does not include ${what.charAt(0).toLowerCase()}${what.slice(1)}, or ${part} is not switched on for this organisation.`
              : `${what} could not be loaded. Try again in a moment.`}
          </p>
          {result.kind === "no-access" ? <AskForAccess /> : null}
        </div>
      )}
    </Shell>
  );
}
