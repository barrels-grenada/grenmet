import { readSessionCookie } from "@barrelsgd/auth/server";
import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import type { ShelfKind } from "@/components/app-gallery/app-tile";
import {
  APPS_DESCRIPTION,
  AppDetails,
  AppTile,
  CLOSE_CLASS,
  SHELF_GRID,
  STORE_LINK,
} from "@/components/app-gallery/app-tile";
import { textLinkClass } from "@/components/form-styles";
import { accountAppUrls } from "@/lib/account-app-urls";
import { listAccountApps } from "@/lib/account-apps";
import type { GalleryAccountApp } from "@/lib/app-gallery";
import { galleryTile, storeHref } from "@/lib/app-gallery";
import { getAuthConfig } from "@/lib/auth-config";
import { OTHER_ACCOUNT, OTHER_ACCOUNT_NOTICE } from "@/lib/page-account";
import { requireSession } from "@/lib/session";
import { joinAppFromAccount, leaveAppFromAccount } from "./actions";

export const metadata: Metadata = { title: "Apps — Barrels" };
export const dynamic = "force-dynamic";

const NOTICES: Readonly<Record<string, string>> = {
  failed: "That didn't work. Try again, or ask the team if it keeps happening.",
  joined: "You joined the app.",
  [OTHER_ACCOUNT]: OTHER_ACCOUNT_NOTICE,
  requested: "Request sent. You can sign in once an administrator approves it.",
  left: "You left the app and signed out of it. Your other apps are unchanged.",
  "left-still":
    "You left the app, but an administrator still gives you access through a role.",
};

const ACTIONS = { join: joinAppFromAccount, leave: leaveAppFromAccount };

/** One shelf of tiles. It always renders: an empty one says so in a line. */
function Shelf({
  apps,
  empty,
  id,
  shelf,
  title,
}: {
  readonly apps: readonly GalleryAccountApp[];
  readonly empty: string;
  readonly id: string;
  readonly shelf: ShelfKind;
  readonly title: string;
}) {
  const urls = accountAppUrls();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 className="text-foreground text-lg font-semibold" id={id}>
        {title}
      </h2>
      {apps.length > 0 ? (
        <ul className={SHELF_GRID}>
          {apps.map((app) => (
            <AppTile
              actions={ACTIONS}
              app={app}
              key={app.key}
              shelf={shelf}
              tile={galleryTile(app, urls)}
            />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">{empty}</p>
      )}
    </section>
  );
}

/**
 * The details of the app named by `?app=`, in the page itself: where a tile's
 * link leads before the script loads, with scripts off, or in a new tab, so
 * Join, Leave and the wording never depend on script. It is server-rendered
 * whenever `?app=` names an app the person is offered, script or not; with
 * script a tile click opens the sheet instead of coming here.
 */
function OpenDetails({ app }: { readonly app: GalleryAccountApp }) {
  const tile = galleryTile(app, accountAppUrls());
  return (
    <section
      aria-label={`${tile.name} details`}
      className="border-border bg-popover text-popover-foreground scroll-mt-4 rounded-2xl border sm:max-w-sm"
      id="app-details"
    >
      <AppDetails
        actions={ACTIONS}
        app={app}
        close={
          <a className={CLOSE_CLASS} href="/apps">
            Close
          </a>
        }
        tile={tile}
      />
    </section>
  );
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AppsPage({ searchParams }: PageProps) {
  await requireSession("/apps");
  const token = await readSessionCookie(getAuthConfig());
  const apps = token ? await listAccountApps(token) : [];
  // Fixed codes only: an unknown notice shows nothing and is never echoed.
  const params = await searchParams;
  // Only an app the API listed for this person is shown; the value is never echoed.
  const open =
    typeof params.app === "string"
      ? apps.find((app) => app.key === params.app)
      : undefined;
  const noticeParam = params.notice;
  const noticeCode = typeof noticeParam === "string" ? noticeParam : "";
  const notice = Object.hasOwn(NOTICES, noticeCode)
    ? NOTICES[noticeCode]
    : undefined;

  return (
    <AccountPage current="apps" description={APPS_DESCRIPTION} title="Apps">
      {notice ? (
        <p className="text-muted-foreground text-sm" role="status">
          {notice}
        </p>
      ) : null}
      {open ? <OpenDetails app={open} /> : null}
      <div className="flex flex-col gap-5">
        <Shelf
          apps={apps.filter((app) => app.joined)}
          empty="You have not joined an app yet. Pick one under More apps."
          id="your-apps"
          shelf="yours"
          title="Your apps"
        />
        <Shelf
          apps={apps.filter((app) => !app.joined)}
          empty="There are no more apps to join just now."
          id="more-apps"
          shelf="more"
          title="More apps"
        />
        <a className={textLinkClass} href={storeHref()}>
          {STORE_LINK.label}
        </a>
      </div>
    </AccountPage>
  );
}
